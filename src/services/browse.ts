import * as gb from "../git/browse.ts";
import { ServiceError } from "./errors.ts";
import { repoDir, type Repo } from "./repos.ts";

const HEX_SHA = /^[0-9a-f]{4,64}$/i;
/** Ref names as typed in a URL: no leading dash, no `..`, nothing exotic. */
const REF_CHARS = /^[A-Za-z0-9._\/@+-]{1,250}$/;

export const dirOf = (dataDir: string, repo: Repo): string => repoDir(dataDir, repo);

/** True for a string that may be looked up as a ref or sha without being mistaken for an option or a revision expression. */
export function isSafeRef(name: string): boolean {
  return REF_CHARS.test(name) && !name.startsWith("-") && !name.includes("..") && !name.startsWith("/") && !name.endsWith("/") && !name.includes("//") && !name.includes("@{");
}

/** Resolves a branch, tag, `HEAD` or (abbreviated) commit sha to a full commit sha; null when it names no commit. */
export async function resolveRef(dir: string, name: string): Promise<string | null> {
  if (!isSafeRef(name)) return null;
  if (name === "HEAD") return gb.resolveCommit(dir, "HEAD");
  return (
    (await gb.resolveCommit(dir, `refs/heads/${name}`)) ??
    (await gb.resolveCommit(dir, `refs/tags/${name}`)) ??
    (HEX_SHA.test(name) ? await gb.resolveCommit(dir, name.toLowerCase()) : null)
  );
}

async function mustResolve(dir: string, name: string): Promise<string> {
  const sha = await resolveRef(dir, name);
  if (!sha) throw new ServiceError("not_found", `Ref not found: ${name}`);
  return sha;
}

/**
 * Validates a repo-relative path taken from a URL: `a/b/c`, no empty, `.` or `..` parts, no control characters.
 * The empty string is the root.
 */
export function cleanPath(segments: string[]): string {
  for (const s of segments) {
    if (s === "" || s === "." || s === ".." || /[\x00-\x1f\x7f]/.test(s) || s.includes("/")) {
      throw new ServiceError("invalid", "Invalid path");
    }
  }
  return segments.join("/");
}

/**
 * Splits `<ref>/<path>` where the ref may itself contain slashes: the longest prefix naming a branch or tag wins,
 * otherwise the first segment is tried as `HEAD` or a commit sha.
 */
export async function splitRefPath(dir: string, segments: string[]): Promise<{ ref: string; sha: string; path: string }> {
  if (segments.length === 0 || segments[0] === "") throw new ServiceError("invalid", "A ref is required");
  const known = new Set([...(await gb.listRefs(dir, "refs/heads/")), ...(await gb.listRefs(dir, "refs/tags/"))].map((r) => r.name));
  for (let i = segments.length; i >= 1; i--) {
    const name = segments.slice(0, i).join("/");
    if (known.has(name)) {
      const sha = await resolveRef(dir, name);
      if (sha) return { ref: name, sha, path: cleanPath(segments.slice(i)) };
    }
  }
  const first = segments[0]!;
  const sha = await mustResolve(dir, first);
  return { ref: first, sha, path: cleanPath(segments.slice(1)) };
}

// ---- branches and tags ----

export interface BranchOut {
  name: string;
  commit: { sha: string };
  default: boolean;
}

export async function listBranches(dataDir: string, repo: Repo): Promise<BranchOut[]> {
  const refs = await gb.listRefs(dirOf(dataDir, repo), "refs/heads/");
  return refs.map((r) => ({ name: r.name, commit: { sha: r.sha }, default: r.name === repo.default_branch }));
}

export interface TagOut {
  name: string;
  commit: { sha: string };
  /** The tag object's sha when annotated, else null. */
  tag_sha: string | null;
  annotated: boolean;
}

export async function listTags(dataDir: string, repo: Repo): Promise<TagOut[]> {
  const refs = await gb.listRefs(dirOf(dataDir, repo), "refs/tags/");
  const out: TagOut[] = [];
  for (const r of refs) {
    const annotated = r.type === "tag";
    const commit = annotated ? (r.peeledType === "commit" ? r.peeled : null) : r.type === "commit" ? r.sha : null;
    if (commit) out.push({ name: r.name, commit: { sha: commit }, tag_sha: annotated ? r.sha : null, annotated });
  }
  return out;
}

// ---- commits ----

export interface CommitOut extends gb.CommitInfo {}

export interface CommitPage {
  commits: CommitOut[];
  hasNext: boolean;
}

/** One page of history from `ref` (default: the repo's default branch), optionally limited to a path. An empty repo has no commits. */
export async function listCommits(
  dataDir: string,
  repo: Repo,
  opts: { ref?: string; path?: string; page: number; perPage: number },
): Promise<CommitPage> {
  const dir = dirOf(dataDir, repo);
  let sha: string | null;
  if (opts.ref) sha = await mustResolve(dir, opts.ref);
  else sha = await resolveRef(dir, repo.default_branch);
  if (!sha) return { commits: [], hasNext: false };
  let path: string | undefined;
  if (opts.path) path = cleanPath(opts.path.split("/"));
  const rows = await gb.logCommits(dir, { rev: sha, skip: (opts.page - 1) * opts.perPage, limit: opts.perPage + 1, path });
  return { commits: rows.slice(0, opts.perPage), hasNext: rows.length > opts.perPage };
}

export interface Stats {
  additions: number;
  deletions: number;
  total: number;
}

export function statsOf(files: gb.DiffFile[]): Stats {
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  return { additions, deletions, total: additions + deletions };
}

export interface CommitDetail extends CommitOut {
  stats: Stats;
  files: gb.DiffFile[];
}

/** A commit with the files it changed relative to its first parent (or the empty tree for a root commit). */
export async function getCommit(dataDir: string, repo: Repo, ref: string): Promise<CommitDetail> {
  const dir = dirOf(dataDir, repo);
  const sha = await mustResolve(dir, ref);
  const [commit] = await gb.logCommits(dir, { rev: sha, limit: 1 });
  if (!commit) throw new ServiceError("not_found", `Commit not found: ${ref}`);
  const files = await gb.diffFiles(dir, commit.parents[0] ?? null, sha);
  return { ...commit, stats: statsOf(files), files };
}

// ---- tree and raw ----

export interface EntryOut {
  name: string;
  path: string;
  type: string;
  mode: string;
  sha: string;
  size: number | null;
}

const entryOut = (e: gb.TreeEntry): EntryOut => ({ name: e.path.slice(e.path.lastIndexOf("/") + 1), path: e.path, type: e.type, mode: e.mode, sha: e.sha, size: e.size });

export type TreeOut =
  | { ref: string; commit: string; path: string; type: "tree"; entries: EntryOut[] }
  | { ref: string; commit: string; path: string; type: "blob" | "commit"; entry: EntryOut };

/** The directory listing at `<ref>/<path>`; for a file, its metadata. */
export async function getTree(dataDir: string, repo: Repo, segments: string[]): Promise<TreeOut> {
  const dir = dirOf(dataDir, repo);
  const { ref, sha, path } = await splitRefPath(dir, segments);
  const base = { ref, commit: sha, path };
  if (path === "") return { ...base, type: "tree", entries: (await gb.lsTree(dir, sha)).map(entryOut) };
  const self = (await gb.lsTree(dir, sha, path)).find((e) => e.path === path);
  if (!self) throw new ServiceError("not_found", `Path not found: ${path}`);
  if (self.type !== "tree") return { ...base, type: self.type as "blob" | "commit", entry: entryOut(self) };
  return { ...base, type: "tree", entries: (await gb.lsTree(dir, sha, path + "/")).map(entryOut) };
}

export interface PathsOut {
  ref: string;
  commit: string;
  truncated: boolean;
  paths: string[];
}

/** Every path at `<ref>`, for the file tree. */
export async function getPaths(dataDir: string, repo: Repo, segments: string[]): Promise<PathsOut> {
  const dir = dirOf(dataDir, repo);
  const { ref, sha } = await splitRefPath(dir, segments);
  const { paths, truncated } = await gb.lsPaths(dir, sha);
  return { ref, commit: sha, truncated, paths };
}

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  pdf: "application/pdf",
  json: "application/json; charset=utf-8",
  // Markup that browsers would run is served as plain text.
  html: "text/plain; charset=utf-8",
  htm: "text/plain; charset=utf-8",
  svg: "text/plain; charset=utf-8",
  xml: "text/plain; charset=utf-8",
  js: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  css: "text/plain; charset=utf-8",
};

/** Content type for a blob: by extension, else text when the first bytes hold no NUL, else octet-stream. */
export function contentTypeFor(name: string, head: Uint8Array): string {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  const known = TYPES[ext];
  if (known) return known;
  return head.subarray(0, 8000).includes(0) ? "application/octet-stream" : "text/plain; charset=utf-8";
}

export interface RawFile {
  name: string;
  sha: string;
  size: number;
  contentType: string;
  shouldDownload: boolean;
  body: ReadableStream<Uint8Array>;
}

/** Streams the blob at `<ref>/<path>` from `git cat-file`. */
export async function getRaw(dataDir: string, repo: Repo, segments: string[]): Promise<RawFile> {
  const dir = dirOf(dataDir, repo);
  const { sha: commit, path } = await splitRefPath(dir, segments);
  if (path === "") throw new ServiceError("invalid", "A file path is required");
  const entry = (await gb.lsTree(dir, commit, path)).find((e) => e.path === path);
  if (!entry) throw new ServiceError("not_found", `Path not found: ${path}`);
  if (entry.type !== "blob") throw new ServiceError("invalid", `${path} is a ${entry.type === "tree" ? "directory" : "submodule"}, not a file`);

  const name = path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
  const proc = gb.catBlob(dir, entry.sha);
  const reader = proc.stdout.getReader();
  const first = await reader.read();
  const head = first.value ?? new Uint8Array();
  const contentType = contentTypeFor(path, head);
  const shouldDownload = contentType === "application/octet-stream";
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.length) controller.enqueue(head);
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel() {
      proc.kill();
    },
  });
  return { name, sha: entry.sha, size: entry.size ?? 0, contentType, shouldDownload, body };
}

// ---- compare ----

export interface CompareOut {
  base: string;
  head: string;
  base_commit: string;
  head_commit: string;
  merge_base_commit: string | null;
  status: "identical" | "ahead" | "behind" | "diverged";
  ahead_by: number;
  behind_by: number;
  total_commits: number;
  commits: CommitOut[];
  stats: Stats;
  files: gb.DiffFile[];
}

const MAX_COMPARE_COMMITS = 250;

/** `base...head`: what `head` has that `base` lacks. Files are diffed from the merge base, commits are `base..head` oldest first. */
export async function compare(dataDir: string, repo: Repo, base: string, head: string): Promise<CompareOut> {
  const dir = dirOf(dataDir, repo);
  const [baseSha, headSha] = [await mustResolve(dir, base), await mustResolve(dir, head)];
  const mb = await gb.mergeBase(dir, baseSha, headSha);
  const [ahead, behind, commits, files] = await Promise.all([
    gb.countRevs(dir, `${baseSha}..${headSha}`),
    gb.countRevs(dir, `${headSha}..${baseSha}`),
    gb.logCommits(dir, { rev: `${baseSha}..${headSha}`, limit: MAX_COMPARE_COMMITS, reverse: true }),
    gb.diffFiles(dir, mb ?? baseSha, headSha),
  ]);
  const status = ahead === 0 && behind === 0 ? "identical" : behind === 0 ? "ahead" : ahead === 0 ? "behind" : "diverged";
  return {
    base,
    head,
    base_commit: baseSha,
    head_commit: headSha,
    merge_base_commit: mb,
    status,
    ahead_by: ahead,
    behind_by: behind,
    total_commits: ahead,
    commits,
    stats: statsOf(files),
    files,
  };
}
