/**
 * Resolving `uses:` — finding an action on disk and reading its `action.yml`.
 *
 * A local action (`./tools/thing`) resolves inside the checkout. A remote one
 * (`owner/repo[/sub]@ref`) is fetched with a shallow git fetch from the configured registry
 * (github.com by default) into a cache keyed by the resolved SHA, so `@v4` cannot change under a
 * run and nothing is fetched twice. No credentials and no identifying headers are ever sent.
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { git, gitOk } from "../git/exec.ts";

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
}

export class ActionError extends Error {}

/** One `owner`, `repo` or subdirectory segment: visible characters git and paths agree on, and never a relative-path escape or a leading option dash. */
const SEGMENT = /^(?!\-)[A-Za-z0-9._-]+$/;
/** A ref: the segment charset plus `/`, and never a leading dash (git option injection) or a `..` (reflog/query syntax). */
const REF = /^(?!\-)(?![/])[A-Za-z0-9._/-]+$/;

/** `owner/repo/sub/path@ref` → its parts. Returns null for a local or docker reference, or anything that could escape the cache or inject git options. */
export function parseUses(uses: string): { owner: string; repo: string; subdir: string; ref: string } | null {
  if (uses.startsWith("./") || uses.startsWith("../") || uses.startsWith("docker://")) return null;
  const at = uses.lastIndexOf("@");
  if (at <= 0) return null;
  const path = uses.slice(0, at);
  const ref = uses.slice(at + 1);
  const parts = path.split("/");
  if (parts.length < 2 || parts.some((p) => p === "." || p === ".." || !SEGMENT.test(p))) return null;
  if (!ref || ref.includes("..") || !REF.test(ref)) return null;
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

async function readActionYaml(dir: string): Promise<ActionDefinition> {
  for (const name of ["action.yml", "action.yaml"]) {
    const file = Bun.file(join(dir, name));
    if (!(await file.exists())) continue;
    const parsed = (parseYaml(await file.text()) ?? {}) as Partial<ActionDefinition>;
    if (!parsed.runs?.using) throw new ActionError(`${join(dir, name)}: missing \`runs.using\``);
    return { dir, name: parsed.name, inputs: parsed.inputs ?? {}, outputs: parsed.outputs ?? {}, runs: parsed.runs };
  }
  throw new ActionError(`no action.yml or action.yaml in ${dir}`);
}

/**
 * Fetches `owner/repo@ref` into the cache and returns its directory. The ref is resolved to a SHA
 * first so the cache entry is immutable — a moved tag gives a new entry rather than mutating one.
 * Reusable workflows are fetched the same way, which is why this is exported.
 */
export async function fetchRepoAtRef(owner: string, repo: string, ref: string, opts: ResolveOptions): Promise<string> {
  if (!allowed(owner, repo, opts.allow)) throw new ActionError(`action ${owner}/${repo} is not in BUHTIG_ACTIONS_ALLOW`);
  const url = `${(opts.registry ?? DEFAULT_REGISTRY).replace(/\/$/, "")}/${owner}/${repo}`;
  const sha = /^[0-9a-f]{40}$/.test(ref) ? ref : await resolveRemoteRef(url, ref, `${owner}/${repo}`);
  const dir = join(opts.cacheDir, owner, repo, sha);
  if (existsSync(join(dir, ".git"))) return dir;

  await mkdir(dir, { recursive: true });
  await gitOk(["init", "--quiet"], { cwd: dir });
  await gitOk(["remote", "add", "origin", url], { cwd: dir });
  const fetched = await git(["fetch", "--depth", "1", "--quiet", "origin", sha], { cwd: dir });
  if (fetched.code !== 0) throw new ActionError(`fetching ${owner}/${repo}@${ref}: ${fetched.stderr.trim()}`);
  await gitOk(["checkout", "--quiet", "FETCH_HEAD"], { cwd: dir });
  return dir;
}

async function resolveRemoteRef(url: string, ref: string, label: string): Promise<string> {
  const result = await git(["ls-remote", url, ref, `refs/tags/${ref}`, `refs/heads/${ref}`]);
  if (result.code !== 0) throw new ActionError(`resolving ${label}@${ref}: ${result.stderr.trim()}`);
  const first = result.stdout.split("\n").find((line) => line.trim().length > 0);
  const sha = first?.split("\t")[0]?.trim();
  if (!sha) throw new ActionError(`${label}@${ref} does not exist`);
  return sha;
}

/** Resolves a `uses:` value to an action on disk, fetching it if needed. */
export async function resolveAction(uses: string, opts: ResolveOptions): Promise<ActionDefinition> {
  // `uses: docker://image` has no action.yml: the image is the action, and `with:` carries its args.
  if (uses.startsWith("docker://")) {
    return { dir: opts.workspace, inputs: {}, outputs: {}, runs: { using: "docker", image: uses } };
  }
  if (uses.startsWith("./") || uses.startsWith("../") || isAbsolute(uses)) {
    const dir = resolve(opts.workspace, uses);
    if (!dir.startsWith(resolve(opts.workspace))) throw new ActionError(`local action escapes the workspace: ${uses}`);
    return readActionYaml(dir);
  }
  const parsed = parseUses(uses);
  if (!parsed) throw new ActionError(`unsupported \`uses\`: ${uses}`);
  const root = await fetchRepoAtRef(parsed.owner, parsed.repo, parsed.ref, opts);
  return readActionYaml(parsed.subdir ? join(root, parsed.subdir) : root);
}

/** `node20` → the `node` binary to run it with. Anything else is left to the caller to reject. */
export function nodeRuntime(using: string): string | null {
  return /^node\d+$/.test(using) ? "node" : null;
}
