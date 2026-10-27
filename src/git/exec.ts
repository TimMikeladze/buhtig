import { join } from "node:path";

/** Identity for commits the server writes (merges, squashes). */
export const SERVER_IDENTITY = { name: "buhtig", email: "buhtig@localhost" };

const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const REPO_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

export function isValidOwner(name: string): boolean {
  return OWNER_RE.test(name);
}

export function isValidRepoName(name: string): boolean {
  return REPO_RE.test(name) && !name.includes("..") && !name.endsWith(".git") && !name.endsWith(".");
}

/** Throws unless owner and repo are safe to put in a filesystem path. */
export function assertValidRepoRef(owner: string, repo: string): void {
  if (!isValidOwner(owner)) throw new Error(`invalid owner name: ${JSON.stringify(owner)}`);
  if (!isValidRepoName(repo)) throw new Error(`invalid repo name: ${JSON.stringify(repo)}`);
}

/** Absolute path of the bare repo `repos/<owner>/<name>.git`; validates both names first. */
export function repoPath(dataDir: string, owner: string, repo: string): string {
  assertValidRepoRef(owner, repo);
  return join(dataDir, "repos", owner, `${repo}.git`);
}

/** Env for every git child: the host's system/global config, prompts and identity never leak in. */
export function gitEnv(extra: Record<string, string> = {}, network = false): Record<string, string> {
  const env: Record<string, string> = {
    PATH: Bun.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
    HOME: Bun.env.HOME ?? "/",
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: SERVER_IDENTITY.name,
    GIT_AUTHOR_EMAIL: SERVER_IDENTITY.email,
    GIT_COMMITTER_NAME: SERVER_IDENTITY.name,
    GIT_COMMITTER_EMAIL: SERVER_IDENTITY.email,
  };
  return { ...env, ...extra, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: network ? "file:http:https" : "file" };
}

export interface GitOptions {
  cwd?: string;
  /** Written to the child's stdin. */
  stdin?: string | Uint8Array;
  env?: Record<string, string>;
  /** Kill the child after this many milliseconds (network fetches, which can hang on a dead upstream). */
  timeoutMs?: number;
  /** Only explicit network operations may fetch HTTP remotes; ordinary reads cannot lazily fetch. */
  network?: boolean;
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs git with an argument array (never a shell) and collects its output. Does not throw on a non-zero exit. */
export async function git(args: string[], opts: GitOptions = {}): Promise<GitResult> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: opts.cwd,
    env: gitEnv(opts.env, opts.network),
    stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
    stdout: "pipe",
    stderr: "pipe",
    ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs, killSignal: "SIGKILL" as const }),
  });
  const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  return { code, stdout, stderr };
}

/** Starts git with an argument array and piped stdin/stdout/stderr, for streaming (smart HTTP). The caller owns the process. */
export function spawnGit(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) {
  return Bun.spawn(["git", ...args], {
    cwd: opts.cwd,
    env: gitEnv(opts.env),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** Like git() but returns trimmed stdout and throws on a non-zero exit. */
export async function gitOk(args: string[], opts: GitOptions = {}): Promise<string> {
  const r = await git(args, opts);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed (${r.code}): ${r.stderr.trim()}`);
  return r.stdout.trim();
}

export const MIN_GIT_VERSION: [number, number] = [2, 38];

export function parseGitVersion(output: string): [number, number] | null {
  const m = /git version (\d+)\.(\d+)/.exec(output);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Fails with a clear message when git is missing or older than 2.38. Returns the version string. */
export async function checkGit(): Promise<string> {
  let out: string;
  try {
    out = await gitOk(["--version"]);
  } catch {
    throw new Error("git was not found on PATH; buhtig needs git >= 2.38");
  }
  const v = parseGitVersion(out);
  if (!v || v[0] < MIN_GIT_VERSION[0] || (v[0] === MIN_GIT_VERSION[0] && v[1] < MIN_GIT_VERSION[1])) {
    throw new Error(`buhtig needs git >= ${MIN_GIT_VERSION.join(".")}, found: ${out}`);
  }
  return out;
}
