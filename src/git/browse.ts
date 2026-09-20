import { git, gitEnv } from "./exec.ts";

/** The well-known empty tree, the base for diffing a root commit. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const SEP = "\x1f";

/** Runs git against a bare repo. Every revision passed in here is a full sha the service already resolved. */
async function run(dir: string, args: string[]): Promise<string> {
  const r = await git(["--git-dir", dir, ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed (${r.code}): ${r.stderr.trim()}`);
  return r.stdout;
}

export interface RefInfo {
  name: string;
  /** What the ref points at (the tag object for an annotated tag). */
  sha: string;
  type: string;
  /** For an annotated tag: the object it points to, and that object's type. */
  peeled: string | null;
  peeledType: string | null;
}

/** Refs under `refs/heads/` or `refs/tags/`, sorted by name, with the prefix removed. */
export async function listRefs(dir: string, prefix: "refs/heads/" | "refs/tags/"): Promise<RefInfo[]> {
  const format = ["%(refname)", "%(objectname)", "%(objecttype)", "%(*objectname)", "%(*objecttype)"].join("%00");
  const out = await run(dir, ["for-each-ref", "--sort=refname", `--format=${format}`, prefix]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, sha, type, peeled, peeledType] = line.split("\0") as [string, string, string, string, string];
      return { name: name.slice(prefix.length), sha, type, peeled: peeled || null, peeledType: peeledType || null };
    });
}

/** Full sha of the commit `rev` names (a sha, `HEAD` or a fully qualified ref), or null. */
export async function resolveCommit(dir: string, rev: string): Promise<string | null> {
  const r = await git(["--git-dir", dir, "rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`]);
  const sha = r.stdout.trim();
  return r.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

export interface Person {
  name: string;
  email: string;
  date: string;
}

export interface CommitInfo {
  sha: string;
  tree: string;
  parents: string[];
  author: Person;
  committer: Person;
  message: string;
}

const LOG_FORMAT = ["%H", "%T", "%P", "%an", "%ae", "%aI", "%cn", "%ce", "%cI", "%B"].join("%x1f");

export interface LogOptions {
  /** A sha or a `sha..sha` range. */
  rev: string;
  skip?: number;
  limit?: number;
  /** Only commits touching this path (literal, not a glob). */
  path?: string;
  /** Oldest first. */
  reverse?: boolean;
}

export async function logCommits(dir: string, opts: LogOptions): Promise<CommitInfo[]> {
  const args = ["--literal-pathspecs", "log", "-z", `--format=${LOG_FORMAT}`];
  if (opts.skip) args.push(`--skip=${opts.skip}`);
  if (opts.limit !== undefined) args.push(`--max-count=${opts.limit}`);
  if (opts.reverse) args.push("--reverse");
  args.push("--end-of-options", opts.rev);
  if (opts.path) args.push("--", opts.path);
  const out = await run(dir, args);
  return out
    .split("\0")
    .filter((rec) => rec.trim() !== "")
    .map((rec) => {
      const f = rec.replace(/^\n/, "").split(SEP);
      return {
        sha: f[0]!,
        tree: f[1]!,
        parents: f[2] ? f[2].split(" ") : [],
        author: { name: f[3]!, email: f[4]!, date: f[5]! },
        committer: { name: f[6]!, email: f[7]!, date: f[8]! },
        message: f.slice(9).join(SEP).trimEnd(),
      };
    });
}

/** Number of commits reachable from `range`'s tip but not its base (`a..b`). */
export async function countRevs(dir: string, range: string): Promise<number> {
  return Number((await run(dir, ["rev-list", "--count", "--end-of-options", range])).trim());
}

/** Best common ancestor of two commits, or null for unrelated histories. */
export async function mergeBase(dir: string, a: string, b: string): Promise<string | null> {
  const r = await git(["--git-dir", dir, "merge-base", a, b]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export type FileStatus = "added" | "removed" | "modified" | "renamed" | "copied" | "changed";

export interface DiffFile {
  filename: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  changes: number;
  previous_filename?: string;
  binary?: boolean;
  /** Unified diff hunks; absent for binary files, pure renames and very large diffs. */
  patch?: string;
}

const STATUS: Record<string, FileStatus> = { A: "added", D: "removed", M: "modified", R: "renamed", C: "copied", T: "changed" };
const MAX_PATCH_CHARS = 200_000;

/** Files changed going from tree-ish `base` (null: nothing) to `head`, with per-file stats and patch. */
export async function diffFiles(dir: string, base: string | null, head: string): Promise<DiffFile[]> {
  const common = ["diff", "-M", "--no-ext-diff", "--no-textconv", "--no-color"];
  const range = [base ?? EMPTY_TREE, head];
  const [raw, numstat, patch] = await Promise.all([
    run(dir, [...common, "--raw", "-z", ...range]),
    run(dir, [...common, "--numstat", "-z", ...range]),
    run(dir, [...common, "-p", ...range]),
  ]);

  const files: DiffFile[] = [];
  const rt = raw.split("\0");
  for (let i = 0; i < rt.length; i++) {
    const meta = rt[i]!;
    if (!meta.startsWith(":")) continue;
    const code = meta.split(" ")[4] ?? "M";
    const kind = STATUS[code[0]!] ?? "modified";
    if (kind === "renamed" || kind === "copied") {
      files.push({ filename: rt[i + 2]!, status: kind, previous_filename: rt[i + 1]!, additions: 0, deletions: 0, changes: 0 });
      i += 2;
    } else {
      files.push({ filename: rt[i + 1]!, status: kind, additions: 0, deletions: 0, changes: 0 });
      i += 1;
    }
  }

  const nt = numstat.split("\0");
  let n = 0;
  for (let i = 0; i < nt.length && n < files.length; n++) {
    const [add, del, path] = nt[i]!.split("\t") as [string, string, string | undefined];
    if (add === undefined || del === undefined) break;
    i += path === "" ? 3 : 1;
    const f = files[n]!;
    if (add === "-") f.binary = true;
    else {
      f.additions = Number(add);
      f.deletions = Number(del);
      f.changes = f.additions + f.deletions;
    }
  }

  const chunks = patch.split(/^(?=diff --git )/m).filter(Boolean);
  if (chunks.length === files.length) {
    chunks.forEach((chunk, i) => {
      const at = chunk.search(/^@@ /m);
      const hunks = at === -1 ? "" : chunk.slice(at).trimEnd();
      if (hunks && hunks.length <= MAX_PATCH_CHARS) files[i]!.patch = hunks;
    });
  }
  return files;
}

export interface TreeEntry {
  /** Full path from the repo root. */
  path: string;
  mode: string;
  /** `blob`, `tree` or `commit` (a submodule). */
  type: string;
  sha: string;
  /** Bytes; null for trees and submodules. */
  size: number | null;
}

/** Entries of `path` in `commit`: the entry itself for a file, or (with a trailing `/`) a directory's children. Empty path lists the root. */
export async function lsTree(dir: string, commit: string, path = ""): Promise<TreeEntry[]> {
  const args = ["--literal-pathspecs", "ls-tree", "-z", "-l", commit];
  if (path) args.push("--", path);
  const out = await run(dir, args);
  const entries: TreeEntry[] = [];
  for (const rec of out.split("\0")) {
    const m = /^(\d+) (\w+) ([0-9a-f]+) +(-|\d+)\t([\s\S]*)$/.exec(rec);
    if (m) entries.push({ mode: m[1]!, type: m[2]!, sha: m[3]!, size: m[4] === "-" ? null : Number(m[4]), path: m[5]! });
  }
  return entries;
}

export const MAX_TREE_PATHS = 50_000;

/** Every file path in `commit`, in git's own order. Truncated at `MAX_TREE_PATHS`. */
export async function lsPaths(dir: string, commit: string): Promise<{ paths: string[]; truncated: boolean }> {
  const out = await run(dir, ["--literal-pathspecs", "ls-tree", "-r", "-z", "--name-only", "--full-tree", commit]);
  const all = out.split("\0").filter((p) => p !== "");
  return { paths: all.slice(0, MAX_TREE_PATHS), truncated: all.length > MAX_TREE_PATHS };
}

/** Starts `git cat-file blob`; the caller reads `stdout` and kills it if it stops early. */
export function catBlob(dir: string, sha: string) {
  return Bun.spawn(["git", "--git-dir", dir, "cat-file", "blob", sha], { env: gitEnv(), stdin: "ignore", stdout: "pipe", stderr: "ignore" });
}
