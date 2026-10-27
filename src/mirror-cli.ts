import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openData } from "./db/index.ts";
import { authConfigFromEnv } from "./auth/better-auth.ts";
import { ensureSearch, reindexAll } from "./services/search-index.ts";
import type { Database } from "bun:sqlite";
import { loadConfig } from "./config.ts";
import { ServiceError } from "./services/errors.ts";
import {
  createRemote,
  deleteMirror,
  getMirror,
  getRemote,
  MIRROR_MODES,
  MirrorScheduler,
  setMirror,
  syncMirror,
  type MirrorMode,
} from "./services/mirrors.ts";
import { resolveOwner } from "./services/orgs.ts";
import { createRepo, getRepo, type Repo } from "./services/repos.ts";
import type { Output } from "./admin.ts";

export const MIRROR_USAGE = `usage: buhtig mirror <command>

  add <owner>/<name> --from <url> [--mode full|minimal|proxy] [--branch <b>]
                     [--token <t>] [--interval 900] [--ttl 60] [--data <dir>]
  list [--data <dir>]
  sync [<owner>/<name>] [--data <dir>]      (no target: every mirror whose interval has elapsed)
  remove <owner>/<name> [--data <dir>]      (keeps the repo; it becomes writable)

Modes: full replicates everything; minimal fetches commits and trees only
(--filter=blob:none, hydrated before serving); proxy is minimal plus a pull-through cache
refreshed on clone. A mirrored repo is read-only over git.`;

const consoleOutput: Output = { out: (l) => console.log(l), err: (l) => console.error(l) };

const OPTIONS = {
  data: { type: "string" },
  from: { type: "string" },
  mode: { type: "string" },
  branch: { type: "string" },
  token: { type: "string" },
  interval: { type: "string" },
  ttl: { type: "string" },
} as const;

async function open(dataFlag: string | undefined) {
  const config = loadConfig({ data: dataFlag });
  if (!config.features.mirrors) throw new Error("mirroring is disabled on this server (BUHTIG_MIRRORS is off)");
  mkdirSync(join(config.dataDir, "repos"), { recursive: true });
  const { db } = await openData(join(config.dataDir, "buhtig.db"), authConfigFromEnv());
  if (ensureSearch(db)) await reindexAll(db, config.dataDir);
  return { db, dataDir: config.dataDir, close: () => db.close() };
}

function splitTarget(raw: string | undefined): [string, string] {
  const parts = (raw ?? "").split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("target must look like owner/name");
  return [parts[0], parts[1]];
}

function mustRepo(db: Database, owner: string, name: string): Repo {
  const repo = getRepo(db, owner, name);
  if (!repo) throw new ServiceError("not_found", `no such repo: ${owner}/${name}`);
  return repo;
}

/** `buhtig mirror ...`: works directly on the data dir, like `buhtig admin`. No running server needed. */
export async function runMirror(argv: string[], output: Output = consoleOutput): Promise<void> {
  const [sub, ...rest] = argv;
  const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  switch (sub) {
    case "add":
      return add(values, positionals, output);
    case "list":
      return list(values, output);
    case "sync":
      return sync(values, positionals, output);
    case "remove":
      return remove(values, positionals, output);
    default:
      throw new Error(`${MIRROR_USAGE}${sub ? `\n\n(unknown subcommand: ${sub})` : ""}`);
  }
}

type Values = { [K in keyof typeof OPTIONS]?: string };

async function add(values: Values, positionals: string[], output: Output): Promise<void> {
  const [owner, name] = splitTarget(positionals[0]);
  if (!values.from) throw new Error("--from <url> is required");
  const mode = (values.mode ?? "full") as MirrorMode;
  if (!MIRROR_MODES.includes(mode)) throw new Error(`--mode must be one of ${MIRROR_MODES.join(", ")}`);
  const { db, dataDir, close } = await open(values.data);
  try {
    let repo = getRepo(db, owner, name);
    if (!repo) {
      const target = resolveOwner(db, owner);
      if (!target) throw new ServiceError("not_found", `no user or org named ${owner}`);
      repo = await createRepo(db, dataDir, target, { name });
      output.err(`created ${owner}/${name}`);
    }
    // A token given here is kept on a remote named after the upstream host, so later syncs reuse it.
    let remoteName: string | undefined;
    if (values.token) {
      const host = new URL(values.from).host;
      remoteName = host.replace(/[^A-Za-z0-9._-]/g, "-");
      const base = new URL(values.from).origin;
      const existing = getRemote(db, remoteName);
      if (existing) db.query("UPDATE remotes SET token = ?, base_url = ? WHERE id = ?").run(values.token, base, existing.id);
      else createRemote(db, { name: remoteName, kind: host === "github.com" ? "github" : "git", base_url: base, token: values.token });
    }
    await setMirror(db, dataDir, repo.id, {
      url: values.from,
      remote: remoteName,
      mode,
      branch: values.branch ?? null,
      interval_s: values.interval ? Number(values.interval) : undefined,
      ttl_s: values.ttl ? Number(values.ttl) : undefined,
    }, { allowInstanceCredentials: true });
    const result = await syncMirror(db, dataDir, repo);
    if (!result.ok) throw new Error(`first sync failed: ${result.error}`);
    output.out(`mirrored ${owner}/${name} from ${values.from} (${mode}) in ${result.duration_ms}ms`);
  } finally {
    close();
  }
}

async function list(values: Values, output: Output): Promise<void> {
  const { db, close } = await open(values.data);
  try {
    const rows = db
      .query<{ owner: string; name: string; url: string; mode: string; last_sync_at: string | null; last_error: string | null }, []>(
        `SELECT COALESCE(u.displayUsername, u.username, o.slug) AS owner, r.name, m.url, m.mode, m.last_sync_at, m.last_error
           FROM mirrors m JOIN repos r ON r.id = m.repo_id
           LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id
          ORDER BY owner, r.name`,
      )
      .all();
    if (rows.length === 0) return output.err("no mirrors");
    for (const r of rows) {
      const state = r.last_error ? `error: ${r.last_error.split("\n")[0]}` : (r.last_sync_at ?? "never synced");
      output.out(`${r.owner}/${r.name}\t${r.mode}\t${r.url}\t${state}`);
    }
  } finally {
    close();
  }
}

async function sync(values: Values, positionals: string[], output: Output): Promise<void> {
  const { db, dataDir, close } = await open(values.data);
  try {
    if (positionals[0]) {
      const [owner, name] = splitTarget(positionals[0]);
      const repo = mustRepo(db, owner, name);
      const result = await syncMirror(db, dataDir, repo);
      if (!result.ok) throw new Error(`sync of ${owner}/${name} failed: ${result.error}`);
      output.out(`synced ${owner}/${name} in ${result.duration_ms}ms`);
      return;
    }
    const synced = await new MirrorScheduler(db, dataDir).tick();
    output.out(`synced ${synced} mirror${synced === 1 ? "" : "s"}`);
  } finally {
    close();
  }
}

async function remove(values: Values, positionals: string[], output: Output): Promise<void> {
  const [owner, name] = splitTarget(positionals[0]);
  const { db, dataDir, close } = await open(values.data);
  try {
    const repo = mustRepo(db, owner, name);
    if (!getMirror(db, repo.id)) throw new ServiceError("not_found", `${owner}/${name} is not a mirror`);
    await deleteMirror(db, dataDir, repo.id);
    output.out(`${owner}/${name} is no longer a mirror; it is writable and keeps what was replicated`);
  } finally {
    close();
  }
}
