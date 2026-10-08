import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { git } from "../git/exec.ts";
import { open, seal } from "./crypto.ts";
import { ServiceError } from "./errors.ts";
import { getRepoById, repoDir, type Repo } from "./repos.ts";
import { secretKey } from "./secrets.ts";
import { checkOutboundUrl } from "./webhook-url.ts";

export const MIRROR_MODES = ["full", "minimal", "proxy"] as const;
export type MirrorMode = (typeof MIRROR_MODES)[number];
export const REMOTE_KINDS = ["github", "buhtig", "git"] as const;
export type RemoteKind = (typeof REMOTE_KINDS)[number];

/** A named upstream host. `token` is only ever read on the way into a git child; the API never returns it. */
export interface Remote {
  id: number;
  name: string;
  kind: RemoteKind;
  base_url: string;
  token: string | null;
  created_at: string;
}

export interface Mirror {
  repo_id: number;
  remote_id: number | null;
  url: string;
  mode: MirrorMode;
  /** Only this branch is replicated when set (minimal and proxy). */
  branch: string | null;
  interval_s: number;
  ttl_s: number;
  last_sync_at: string | null;
  last_error: string | null;
  /** When the blobs a partial mirror skipped were backfilled; null while it is still blobless. */
  hydrated_at: string | null;
  created_at: string;
}

const DEFAULT_BASE: Record<RemoteKind, string> = {
  github: "https://github.com",
  buhtig: "",
  git: "",
};

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}$/;
/** Upstream fetches are network calls on a request path; a hung one must not hold a clone open forever. */
export const SYNC_TIMEOUT_MS = 120_000;
/** Hydration downloads every blob of a repo, so it gets longer than an incremental sync. */
export const HYDRATE_TIMEOUT_MS = 600_000;

export function listRemotes(db: Database): Remote[] {
  return db.query<Remote, []>("SELECT * FROM remotes ORDER BY name").all().map((r) => withPlainToken(db, r));
}

export function getRemote(db: Database, name: string): Remote | null {
  const row = db.query<Remote, [string]>("SELECT * FROM remotes WHERE name = ? COLLATE NOCASE").get(name);
  return row ? withPlainToken(db, row) : null;
}

export interface NewRemote {
  name: string;
  kind: RemoteKind;
  base_url?: string;
  token?: string | null;
}

/** Tokens are sealed like actions secrets: XChaCha20-Poly1305 under `secretKey`, the remote name as AAD so a ciphertext moved between rows will not open. */
function sealToken(db: Database, name: string, token: string): string {
  const { nonce, box } = seal(secretKey(db), new TextEncoder().encode(token), new TextEncoder().encode(`remote-token:${name}`));
  return `v1:${Buffer.from(nonce).toString("base64")}:${Buffer.from(box).toString("base64")}`;
}

/** Decrypts on read; a value without the `v1:` prefix is a plaintext row from before encryption, passed through and sealed on its next update. */
/** A mirror's remote by id, token decrypted: what a git child needs. */
function remoteById(db: Database, id: number | null): Remote | null {
  if (id === null) return null;
  const row = db.query<Remote, [number]>("SELECT * FROM remotes WHERE id = ?").get(id);
  return row ? withPlainToken(db, row) : null;
}

function withPlainToken(db: Database, remote: Remote): Remote {
  if (!remote.token?.startsWith("v1:")) return remote;
  const [, nonce, box] = remote.token.split(":");
  const plain = nonce && box
    ? open(secretKey(db), new Uint8Array(Buffer.from(nonce, "base64")), new Uint8Array(Buffer.from(box, "base64")), new TextEncoder().encode(`remote-token:${remote.name}`))
    : null;
  if (!plain) throw new Error(`remote ${remote.name}: token could not be decrypted (was BUHTIG_SECRET_KEY changed?)`);
  return { ...remote, token: new TextDecoder().decode(plain) };
}

export function createRemote(db: Database, input: NewRemote): Remote {
  if (!NAME_RE.test(input.name)) throw new ServiceError("invalid", "remote name must be 1-39 characters: letters, digits, '.', '-' and '_'");
  const base = (input.base_url ?? DEFAULT_BASE[input.kind]).replace(/\/+$/, "");
  if (!base) throw new ServiceError("invalid", `base_url is required for a ${input.kind} remote`);
  if (!/^https?:\/\//.test(base)) throw new ServiceError("invalid", "base_url must be http or https");
  if (getRemote(db, input.name)) throw new ServiceError("conflict", `a remote named ${input.name} already exists`);
  const token = input.token ? sealToken(db, input.name, input.token) : null;
  db.query("INSERT INTO remotes (name, kind, base_url, token) VALUES (?, ?, ?, ?)").run(input.name, input.kind, base, token);
  return getRemote(db, input.name) as Remote;
}

export function updateRemote(db: Database, remote: Remote, patch: { base_url?: string; token?: string | null }): Remote {
  const base = patch.base_url === undefined ? remote.base_url : patch.base_url.replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new ServiceError("invalid", "base_url must be http or https");
  const token = patch.token === undefined ? remote.token : patch.token || null;
  const stored = token ? sealToken(db, remote.name, token) : null;
  db.query("UPDATE remotes SET base_url = ?, token = ? WHERE id = ?").run(base, stored, remote.id);
  return getRemote(db, remote.name) as Remote;
}

export function deleteRemote(db: Database, remote: Remote): void {
  db.query("DELETE FROM remotes WHERE id = ?").run(remote.id);
}

export function getMirror(db: Database, repoId: number): Mirror | null {
  return db.query<Mirror, [number]>("SELECT * FROM mirrors WHERE repo_id = ?").get(repoId);
}

export function isMirror(db: Database, repoId: number): boolean {
  return db.query("SELECT 1 FROM mirrors WHERE repo_id = ?").get(repoId) !== null;
}

export function deleteMirror(db: Database, repoId: number): void {
  db.query("DELETE FROM mirrors WHERE repo_id = ?").run(repoId);
}

export interface MirrorInput {
  /** A full http(s) URL, or omitted in favour of `remote` + `source`. */
  url?: string;
  /** Name of a configured remote; `source` ("owner/repo") is resolved against its base_url. */
  remote?: string;
  source?: string;
  mode?: MirrorMode;
  branch?: string | null;
  interval_s?: number;
  ttl_s?: number;
}

/** Resolves `{url}` or `{remote, source}` into an upstream URL plus the remote row that carries the token. */
export async function resolveUpstream(db: Database, input: MirrorInput): Promise<{ url: string; remote: Remote | null }> {
  let remote: Remote | null = null;
  if (input.remote) {
    remote = getRemote(db, input.remote);
    if (!remote) throw new ServiceError("not_found", `no remote named ${input.remote}`);
  }
  let url = input.url;
  if (!url) {
    if (!remote || !input.source) throw new ServiceError("invalid", "a mirror needs a url, or a remote and a source like owner/repo");
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(input.source)) throw new ServiceError("invalid", "source must look like owner/repo");
    url = `${remote.base_url}/${input.source}.git`;
  } else if (!remote) {
    // An unnamed URL still picks up a token when a configured remote covers that host.
    remote = listRemotes(db).find((r) => url!.toLowerCase().startsWith(`${r.base_url.toLowerCase()}/`)) ?? null;
  }
  if (url.length > 2000) throw new ServiceError("invalid", "url is too long");
  await checkOutboundUrl(url);
  return { url, remote };
}

/** Attaches (or reconfigures) the mirror on an existing repo. Does not sync. */
export async function setMirror(db: Database, repoId: number, input: MirrorInput): Promise<Mirror> {
  const { url, remote } = await resolveUpstream(db, input);
  const mode = input.mode ?? "full";
  if (!MIRROR_MODES.includes(mode)) throw new ServiceError("invalid", `mode must be one of ${MIRROR_MODES.join(", ")}`);
  const branch = input.branch ?? null;
  if (branch !== null && !/^[A-Za-z0-9._\/-]{1,200}$/.test(branch)) throw new ServiceError("invalid", "branch is not a valid branch name");
  const interval = clamp(input.interval_s ?? 900, 30, 86_400);
  const ttl = clamp(input.ttl_s ?? 60, 0, 86_400);
  db.query(
    `INSERT INTO mirrors (repo_id, remote_id, url, mode, branch, interval_s, ttl_s) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (repo_id) DO UPDATE SET remote_id = excluded.remote_id, url = excluded.url, mode = excluded.mode,
       branch = excluded.branch, interval_s = excluded.interval_s, ttl_s = excluded.ttl_s`,
  ).run(repoId, remote?.id ?? null, url, mode, branch, interval, ttl);
  return getMirror(db, repoId) as Mirror;
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) throw new ServiceError("invalid", "expected a number");
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

/**
 * `-c` config for one git child: the upstream credential as an Authorization header, so the token
 * never lands in git config or in a URL on disk (or in `ps` beyond this one process).
 */
function credentialArgs(remote: Remote | null): string[] {
  if (!remote?.token) return [];
  // buhtig takes its own tokens as Bearer; GitHub (and git hosts generally) want basic auth.
  // A `git` remote may store "user:password" when the host needs a real username.
  const header =
    remote.kind === "buhtig"
      ? `Bearer ${remote.token}`
      : `Basic ${Buffer.from(remote.token.includes(":") ? remote.token : `x-access-token:${remote.token}`).toString("base64")}`;
  return ["-c", `http.extraHeader=Authorization: ${header}`];
}

function refspecs(mirror: Mirror): string[] {
  if (mirror.branch) return [`+refs/heads/${mirror.branch}:refs/heads/${mirror.branch}`];
  return ["+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"];
}

export interface SyncResult {
  ok: boolean;
  /** Seconds spent in the upstream fetch. */
  duration_ms: number;
  error?: string;
}

/**
 * Fetches the upstream into the bare repo. `minimal` and `proxy` fetch with `--filter=blob:none`
 * and leave the upstream configured as a promisor remote, so a blob is only downloaded when
 * something actually reads it — a huge repo replicates in seconds and stays usable.
 */
export async function syncMirror(db: Database, dataDir: string, repo: Repo, mirror?: Mirror): Promise<SyncResult> {
  // One fetch per repo at a time: the scheduler, a pull-through clone and a manual sync can all land together.
  const running = inflightSyncs.get(repo.id);
  if (running) return running;
  const started = runSync(db, dataDir, repo, mirror).finally(() => inflightSyncs.delete(repo.id));
  inflightSyncs.set(repo.id, started);
  return started;
}

const inflightSyncs = new Map<number, Promise<SyncResult>>();

async function runSync(db: Database, dataDir: string, repo: Repo, mirror?: Mirror): Promise<SyncResult> {
  const m = mirror ?? getMirror(db, repo.id);
  if (!m) throw new ServiceError("not_found", `${repo.owner}/${repo.name} is not a mirror`);
  const remote = remoteById(db, m.remote_id);
  const dir = repoDir(dataDir, repo);
  if (!existsSync(dir)) throw new ServiceError("not_found", `the bare repo for ${repo.owner}/${repo.name} is missing from disk`);
  // A hydrated mirror has all its blobs and must keep them: filtering again would strip new commits bare.
  const partial = m.mode !== "full" && !m.hydrated_at;
  const started = Date.now();

  // Re-checked on every sync, not just when the mirror was created: the name may resolve somewhere else now.
  try {
    await checkOutboundUrl(m.url);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    db.query("UPDATE mirrors SET last_error = ? WHERE repo_id = ?").run(error.slice(0, 2000), repo.id);
    return { ok: false, duration_ms: 0, error };
  }

  // The URL is stored on the remote so lazy promisor fetches (partial clone) can find it later.
  await git(["remote", "remove", "upstream"], { cwd: dir });
  await git(["remote", "add", "upstream", m.url], { cwd: dir });
  if (partial) {
    await git(["config", "remote.upstream.promisor", "true"], { cwd: dir });
    await git(["config", "remote.upstream.partialclonefilter", "blob:none"], { cwd: dir });
  }

  const args = [
    ...credentialArgs(remote),
    "fetch",
    "--prune",
    "--quiet",
    ...(partial ? ["--filter=blob:none"] : []),
    "upstream",
    ...refspecs(m),
  ];
  const res = await git(args, { cwd: dir, timeoutMs: SYNC_TIMEOUT_MS });
  const duration_ms = Date.now() - started;
  if (res.code !== 0) {
    const timedOut = duration_ms >= SYNC_TIMEOUT_MS;
    const error = (timedOut ? `fetch timed out after ${SYNC_TIMEOUT_MS}ms` : scrub(res.stderr.trim(), remote)) || "fetch failed";
    db.query("UPDATE mirrors SET last_error = ? WHERE repo_id = ?").run(error.slice(0, 2000), repo.id);
    return { ok: false, duration_ms, error };
  }

  await adoptDefaultBranch(db, dir, repo, m);
  db.query("UPDATE mirrors SET last_sync_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), last_error = NULL WHERE repo_id = ?").run(repo.id);
  return { ok: true, duration_ms };
}

/** Points HEAD at the upstream's default branch (or the single mirrored branch) when it exists locally. */
async function adoptDefaultBranch(db: Database, dir: string, repo: Repo, mirror: Mirror): Promise<void> {
  let branch = mirror.branch;
  if (!branch) {
    // Ask the upstream what its HEAD is, then read it back off the remote-tracking ref (git's own message varies).
    await git(["remote", "set-head", "upstream", "--auto"], { cwd: dir });
    const head = await git(["symbolic-ref", "--quiet", "refs/remotes/upstream/HEAD"], { cwd: dir });
    branch = head.code === 0 ? (head.stdout.trim().replace(/^refs\/remotes\/upstream\//, "") || null) : null;
  }
  if (!branch) return;
  const exists = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: dir });
  if (exists.code !== 0) return;
  await git(["symbolic-ref", "HEAD", `refs/heads/${branch}`], { cwd: dir });
  if (branch !== repo.default_branch) db.query("UPDATE repos SET default_branch = ? WHERE id = ?").run(branch, repo.id);
}

/** A token can appear in git's error output when the upstream URL carried one; never store that. */
function scrub(text: string, remote: Remote | null): string {
  let out = text.replace(/\/\/[^/@\s]*@/g, "//");
  if (remote?.token) out = out.split(remote.token).join("***");
  return out;
}

/**
 * Downloads the blobs a `minimal` or `proxy` mirror skipped.
 *
 * A blobless repo cannot serve an ordinary clone: git's upload-pack refuses to lazily fetch from a
 * promisor remote while it is serving ("lazy fetching disabled"), and the client gets a corrupt-looking
 * pack. So the cheap fetch is what replication costs, and the first clone pays for the blobs — once.
 * After this the mirror is complete and every later sync is unfiltered.
 */
export async function hydrateMirror(db: Database, dataDir: string, repo: Repo, mirror?: Mirror): Promise<SyncResult> {
  const m = mirror ?? getMirror(db, repo.id);
  if (!m) throw new ServiceError("not_found", `${repo.owner}/${repo.name} is not a mirror`);
  if (m.hydrated_at || m.mode === "full") return { ok: true, duration_ms: 0 };
  const dir = repoDir(dataDir, repo);
  if (!existsSync(dir)) throw new ServiceError("not_found", `the bare repo for ${repo.owner}/${repo.name} is missing from disk`);
  const remote = remoteById(db, m.remote_id);
  const started = Date.now();

  // The filter has to come off the remote first, or --refetch just reapplies it.
  await git(["config", "--unset", "remote.upstream.partialclonefilter"], { cwd: dir });
  await git(["config", "--unset", "remote.upstream.promisor"], { cwd: dir });
  const res = await git([...credentialArgs(remote), "fetch", "--refetch", "--quiet", "upstream", ...refspecs(m)], {
    cwd: dir,
    timeoutMs: HYDRATE_TIMEOUT_MS,
  });
  const duration_ms = Date.now() - started;
  if (res.code !== 0) {
    // Put the repo back the way it was: a half-hydrated mirror still serves nothing.
    await git(["config", "remote.upstream.promisor", "true"], { cwd: dir });
    await git(["config", "remote.upstream.partialclonefilter", "blob:none"], { cwd: dir });
    const error = scrub(res.stderr.trim(), remote) || "hydration fetch failed";
    db.query("UPDATE mirrors SET last_error = ? WHERE repo_id = ?").run(error.slice(0, 2000), repo.id);
    return { ok: false, duration_ms, error };
  }
  await git(["config", "--unset", "extensions.partialclone"], { cwd: dir });
  db.query("UPDATE mirrors SET hydrated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), last_error = NULL WHERE repo_id = ?").run(repo.id);
  return { ok: true, duration_ms };
}

export function mirrorJson(mirror: Mirror, repo: Pick<Repo, "owner" | "name">) {
  return {
    repo: `${repo.owner}/${repo.name}`,
    url: mirror.url,
    mode: mirror.mode,
    branch: mirror.branch,
    interval_s: mirror.interval_s,
    ttl_s: mirror.ttl_s,
    last_sync_at: mirror.last_sync_at,
    last_error: mirror.last_error,
    hydrated_at: mirror.hydrated_at,
    created_at: mirror.created_at,
  };
}

function ageSeconds(iso: string | null): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  return (Date.now() - Date.parse(iso)) / 1000;
}

/** Mirrors whose `interval_s` has elapsed, oldest first. */
export function dueMirrors(db: Database): { repo: Repo; mirror: Mirror }[] {
  return db
    .query<Mirror, []>("SELECT * FROM mirrors ORDER BY last_sync_at IS NOT NULL, last_sync_at")
    .all()
    .filter((m) => ageSeconds(m.last_sync_at) >= m.interval_s)
    .flatMap((mirror) => {
      const repo = getRepoById(db, mirror.repo_id);
      return repo ? [{ repo, mirror }] : [];
    });
}

/**
 * What a mirror needs before upload-pack may serve it: the blobs a partial fetch skipped, and,
 * for a `proxy` mirror past its freshness window, the newest refs from upstream.
 * Concurrent readers share one in-flight pass; a failed refresh on a repo that already has refs is
 * logged and ignored, so the cache keeps serving when the upstream is down.
 */
export class MirrorCache {
  private inflight = new Map<number, Promise<void>>();

  constructor(
    private db: Database,
    private dataDir: string,
  ) {}

  /** Called on `info/refs?service=git-upload-pack`: the first request of every clone and fetch. */
  async prepareForFetch(repo: Repo): Promise<void> {
    const mirror = getMirror(this.db, repo.id);
    if (!mirror) return;
    const needsHydration = mirror.mode !== "full" && !mirror.hydrated_at;
    const stale = mirror.mode === "proxy" && ageSeconds(mirror.last_sync_at) >= mirror.ttl_s;
    if (!needsHydration && !stale) return;
    let pending = this.inflight.get(repo.id);
    if (!pending) {
      pending = this.run(repo, mirror, needsHydration, stale).finally(() => this.inflight.delete(repo.id));
      this.inflight.set(repo.id, pending);
    }
    await pending;
  }

  private async run(repo: Repo, mirror: Mirror, needsHydration: boolean, stale: boolean): Promise<void> {
    if (stale) await this.refresh(repo, mirror);
    if (!needsHydration) return;
    const hydrated = await hydrateMirror(this.db, this.dataDir, repo, getMirror(this.db, repo.id) ?? mirror);
    // Serving a blobless repo hands the client a corrupt pack, so this failure is not survivable.
    if (!hydrated.ok) throw new Error(`could not fetch the blobs of ${repo.owner}/${repo.name} from ${mirror.url}: ${hydrated.error}`);
  }

  private async refresh(repo: Repo, mirror: Mirror): Promise<void> {
    const result = await syncMirror(this.db, this.dataDir, repo, mirror).catch((err) => ({
      ok: false,
      duration_ms: 0,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (result.ok) return;
    // Nothing cached to fall back on: the caller must see the upstream failure rather than an empty repo.
    if (!mirror.last_sync_at) throw new Error(`mirror of ${mirror.url} has never synced: ${result.error}`);
    console.error(`mirror ${repo.owner}/${repo.name}: serving cached refs, upstream fetch failed: ${result.error}`);
  }
}

/** Background loop: syncs every mirror whose interval has elapsed. One repo at a time, so a big fetch never stampedes. */
export class MirrorScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private db: Database,
    private dataDir: string,
    private tickMs = 60_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Syncs everything due now; returns how many repos were synced. Exposed for the CLI and tests. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      for (const { repo, mirror } of dueMirrors(this.db)) {
        const res = await syncMirror(this.db, this.dataDir, repo, mirror).catch((err) => ({
          ok: false,
          duration_ms: 0,
          error: err instanceof Error ? err.message : String(err),
        }));
        if (!res.ok) console.error(`mirror ${repo.owner}/${repo.name}: ${res.error}`);
        done++;
      }
    } finally {
      this.running = false;
    }
    return done;
  }
}
