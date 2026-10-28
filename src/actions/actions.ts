/**
 * Resolving `uses:` — finding an action on disk and reading its `action.yml`.
 *
 * A local action (`./tools/thing`) resolves inside the checkout. A remote one
 * (`owner/repo[/sub]@ref`) is fetched with a shallow git fetch from the configured registry
 * (github.com by default) into a cache keyed by the resolved SHA, so `@v4` cannot change under a
 * run and nothing is fetched twice. No credentials and no identifying headers are ever sent.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { git, gitOk, gitEnv } from "../git/exec.ts";
import { collectProcess } from "./execution.ts";
import { readConfinedText } from "./files.ts";

export const DEFAULT_REGISTRY = "https://github.com";

export interface CompositeStep {
  id?: string;
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  shell?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  "working-directory"?: string;
  "continue-on-error"?: boolean;
}

export interface ActionDefinition {
  /** Where the action's files are. Relative paths in `runs` are relative to this. */
  dir: string;
  /** Trusted mount/cache root and action-relative directory retained after metadata resolution. */
  fileRoot: string;
  relativeDir: string;
  name?: string;
  inputs: Record<string, { default?: string; required?: boolean }>;
  outputs: Record<string, { value?: string }>;
  runs: {
    using: string;
    main?: string;
    pre?: string;
    post?: string;
    "post-if"?: string;
    steps?: CompositeStep[];
    image?: string;
    args?: string[];
    entrypoint?: string;
  };
}

export interface ResolveOptions {
  /** The checkout, which `./…` actions resolve against. */
  workspace: string;
  /** Where fetched actions are cached, usually `<data>/actions-cache`. */
  cacheDir: string;
  /** Base URL actions are fetched from. Default `https://github.com`. */
  registry?: string;
  /** `owner/repo` globs an action must match to be fetched. Empty means everything is allowed. */
  allow?: string[];
  /** Cancels git resolution and fetches with the owning job. */
  signal?: AbortSignal;
}

export class ActionError extends Error {}

/** One `owner`, `repo` or subdirectory segment: visible characters git and paths agree on, and never a relative-path escape or a leading option dash. */
const SEGMENT = /^(?!\-)[A-Za-z0-9._-]+$/;
/** A ref: the segment charset plus `/`, and never a leading dash (git option injection) or a `..` (reflog/query syntax). */
const REF = /^(?!\-)(?![/])[A-Za-z0-9._/-]+$/;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export const MAX_METADATA_BYTES = 1024 * 1024;

/** Shared by action resolution and reusable workflows, including direct fetch callers. */
export function validateRemoteReference(owner: string, repo: string, ref: string): void {
  if ([owner, repo].some((part) => part === "." || part === ".." || !SEGMENT.test(part)) ||
      !ref || ref.includes("..") || !REF.test(ref) || ref.split("/").some((part) => !part || part === ".")) {
    throw new ActionError("invalid remote action or workflow reference");
  }
}

function validMetadataPath(path: string): boolean {
  return !isAbsolute(path) && !path.includes("\\") && path.split("/").every((part) => part && part !== "." && part !== ".." && !part.includes("\0"));
}

/** Metadata comes from the pinned tree, never from a checkout that can contain host symlinks. */
export async function readCommitMetadata(dir: string, sha: string, path: string): Promise<string> {
  if (!SHA.test(sha) || !validMetadataPath(path)) throw new ActionError("invalid workflow metadata path or commit");
  const entry = await git(["--literal-pathspecs", "ls-tree", "-z", sha, "--", path], { cwd: dir });
  if (entry.code !== 0 || !entry.stdout) throw new ActionError(`${path} is not in this commit`);
  const match = /^(100644|100755) blob ([0-9a-f]{40,64})\t([^\0]+)\0$/.exec(entry.stdout);
  if (!match || match[3] !== path) throw new ActionError(`${path} is not a regular file in this commit`);
  const size = Number(await gitOk(["cat-file", "-s", match[2]!], { cwd: dir }));
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_METADATA_BYTES) throw new ActionError(`Workflow metadata exceeds ${MAX_METADATA_BYTES} byte limit`);
  const content = await git(["cat-file", "blob", match[2]!], { cwd: dir });
  if (content.code !== 0) throw new ActionError(`${path} is not in this commit`);
  return content.stdout;
}

/** `owner/repo/sub/path@ref` → its parts. Returns null for a local or docker reference, or anything that could escape the cache or inject git options. */
export function parseUses(uses: string): { owner: string; repo: string; subdir: string; ref: string } | null {
  if (uses.startsWith("./") || uses.startsWith("../") || uses.startsWith("docker://")) return null;
  const at = uses.lastIndexOf("@");
  if (at <= 0) return null;
  const path = uses.slice(0, at);
  const ref = uses.slice(at + 1);
  const parts = path.split("/");
  if (parts.length < 2 || parts.some((p) => p === "." || p === ".." || !SEGMENT.test(p))) return null;
  try { validateRemoteReference(parts[0]!, parts[1]!, ref); } catch { return null; }
  return { owner: parts[0]!, repo: parts[1]!, subdir: parts.slice(2).join("/"), ref };
}

function allowed(owner: string, repo: string, allow: string[] | undefined): boolean {
  if (!allow || allow.length === 0) return true;
  const full = `${owner}/${repo}`;
  return allow.some((pattern) => {
    const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
    return re.test(full);
  });
}

async function readActionYaml(dir: string, root: string): Promise<ActionDefinition> {
  for (const name of ["action.yml", "action.yaml"]) {
    let content: string;
    try {
      content = await readConfinedText(root, join(relative(root, dir), name), MAX_METADATA_BYTES);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new ActionError(`action metadata must be a bounded regular file without symlinks: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = (parseYaml(content) ?? {}) as Partial<ActionDefinition>;
    if (!parsed.runs?.using) throw new ActionError(`${join(dir, name)}: missing \`runs.using\``);
    return { dir, fileRoot: root, relativeDir: relative(root, dir), name: parsed.name, inputs: parsed.inputs ?? {}, outputs: parsed.outputs ?? {}, runs: parsed.runs };
  }
  throw new ActionError(`no action.yml or action.yaml in ${dir}`);
}

/**
 * Fetches `owner/repo@ref` into the cache and returns its directory. The ref is resolved to a SHA
 * first so the cache entry is immutable — a moved tag gives a new entry rather than mutating one.
 * Reusable workflows are fetched the same way, which is why this is exported.
 */
export async function fetchRepoAtRef(owner: string, repo: string, ref: string, opts: ResolveOptions): Promise<string> {
  opts.signal?.throwIfAborted();
  validateRemoteReference(owner, repo, ref);
  if (!allowed(owner, repo, opts.allow)) throw new ActionError(`action ${owner}/${repo} is not in BUHTIG_ACTIONS_ALLOW`);
  const url = `${(opts.registry ?? DEFAULT_REGISTRY).replace(/\/$/, "")}/${owner}/${repo}`;
  const sha = SHA.test(ref) ? ref : await resolveRemoteRef(url, ref, `${owner}/${repo}`, opts.signal);
  const dir = join(opts.cacheDir, owner, repo, sha);
  if (existsSync(join(dir, ".git"))) return dir;

  await mkdir(dirname(dir), { recursive: true });
  const pending = await mkdtemp(join(dirname(dir), ".fetch-"));
  try {
    await actionGitOk(["init", "--quiet"], { cwd: pending, signal: opts.signal });
    await actionGitOk(["remote", "add", "origin", url], { cwd: pending, signal: opts.signal });
    const fetched = await actionGit(["fetch", "--depth", "1", "--quiet", "origin", sha], { cwd: pending, network: true, signal: opts.signal });
    if (fetched.code !== 0) throw new ActionError(`fetching ${owner}/${repo}@${ref}: ${fetched.stderr.trim()}`);
    await actionGitOk(["checkout", "--quiet", "FETCH_HEAD"], { cwd: pending, signal: opts.signal });
    opts.signal?.throwIfAborted();
    try { await rename(pending, dir); }
    catch (error) { if (!existsSync(join(dir, ".git"))) throw error; }
    return dir;
  } finally { await rm(pending, { recursive: true, force: true }); }
}

async function resolveRemoteRef(url: string, ref: string, label: string, signal?: AbortSignal): Promise<string> {
  const result = await actionGit(["ls-remote", "--", url, ref, `refs/tags/${ref}`, `refs/heads/${ref}`], { network: true, signal });
  if (result.code !== 0) throw new ActionError(`resolving ${label}@${ref}: ${result.stderr.trim()}`);
  const first = result.stdout.split("\n").find((line) => line.trim().length > 0);
  const sha = first?.split("\t")[0]?.trim();
  if (!sha || !SHA.test(sha)) throw new ActionError(`${label}@${ref} does not exist or returned an invalid commit`);
  return sha;
}

/** Resolves a `uses:` value to an action on disk, fetching it if needed. */
export async function resolveAction(uses: string, opts: ResolveOptions): Promise<ActionDefinition> {
  opts.signal?.throwIfAborted();
  // `uses: docker://image` has no action.yml: the image is the action, and `with:` carries its args.
  if (uses.startsWith("docker://")) {
    return { dir: opts.workspace, fileRoot: resolve(opts.workspace), relativeDir: "", inputs: {}, outputs: {}, runs: { using: "docker", image: uses } };
  }
  if (uses.startsWith("./") || uses.startsWith("../") || isAbsolute(uses)) {
    const dir = resolve(opts.workspace, uses);
    const path = relative(resolve(opts.workspace), dir);
    if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw new ActionError(`local action escapes the workspace: ${uses}`);
    return readActionYaml(dir, resolve(opts.workspace));
  }
  const parsed = parseUses(uses);
  if (!parsed) throw new ActionError(`unsupported \`uses\`: ${uses}`);
  const root = await fetchRepoAtRef(parsed.owner, parsed.repo, parsed.ref, opts);
  return readActionYaml(parsed.subdir ? join(root, parsed.subdir) : root, resolve(opts.cacheDir));
}

/** `node20` → the `node` binary to run it with. Anything else is left to the caller to reject. */
export function nodeRuntime(using: string): string | null {
  return /^node\d+$/.test(using) ? "node" : null;
}

async function actionGit(args: string[], opts: { cwd?: string; network?: boolean; signal?: AbortSignal }) {
  return collectProcess(["git", ...args], { cwd: opts.cwd, env: gitEnv({}, opts.network), signal: opts.signal });
}

async function actionGitOk(args: string[], opts: { cwd?: string; signal?: AbortSignal }): Promise<string> {
  const result = await actionGit(args, opts);
  if (result.code !== 0) throw new ActionError(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}
