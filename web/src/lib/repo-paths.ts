// URL helpers for the code screens: refs may contain slashes, so `<ref>/<path>` is resolved against the known refs.

const seg = encodeURIComponent;

/** `a/b c` -> `a/b%20c`: each segment encoded, slashes kept. */
export function encodePath(path: string): string {
  return path === "" ? "" : path.split("/").map(seg).join("/");
}

/** Splits a URL splat into non-empty segments. */
export function splitPath(path: string): string[] {
  return path.split("/").filter((s) => s !== "");
}

/**
 * Splits `<ref>/<path>` where the ref may itself contain slashes: the longest prefix naming a known branch or tag
 * wins, otherwise the first segment is the ref (a commit sha or `HEAD`), as on the server.
 */
export function resolveRefPath(segments: string[], refs: Iterable<string>): { ref: string; path: string } | null {
  if (segments.length === 0) return null;
  const known = new Set(refs);
  for (let i = segments.length; i >= 1; i--) {
    const name = segments.slice(0, i).join("/");
    if (known.has(name)) return { ref: name, path: segments.slice(i).join("/") };
  }
  return { ref: segments[0]!, path: segments.slice(1).join("/") };
}

export interface Crumb {
  name: string;
  /** Repo-relative path up to and including this segment. */
  path: string;
}

/** `src/lib/a.ts` -> src, src/lib, src/lib/a.ts. */
export function breadcrumbs(path: string): Crumb[] {
  const parts = splitPath(path);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
}

export function parentPath(path: string): string {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
}

const repoBase = (owner: string, repo: string) => `/${seg(owner)}/${seg(repo)}`;

export function treeHref(owner: string, repo: string, ref: string, path = ""): string {
  return `${repoBase(owner, repo)}/tree/${encodePath(ref)}${path ? `/${encodePath(path)}` : ""}`;
}

export function blobHref(owner: string, repo: string, ref: string, path: string): string {
  return `${repoBase(owner, repo)}/blob/${encodePath(ref)}/${encodePath(path)}`;
}

export function commitsHref(owner: string, repo: string, ref: string): string {
  return `${repoBase(owner, repo)}/commits/${encodePath(ref)}`;
}

export function commitHref(owner: string, repo: string, sha: string): string {
  return `${repoBase(owner, repo)}/commit/${seg(sha)}`;
}

/** The raw endpoint relative to the API base (what `api.bytes` takes). */
export function rawPath(owner: string, repo: string, ref: string, path: string): string {
  return `/repos/${seg(owner)}/${seg(repo)}/raw/${encodePath(ref)}/${encodePath(path)}`;
}

/** The API's raw endpoint for a file, as a browser URL (served as text/plain or an attachment, never as HTML). */
export function rawUrl(owner: string, repo: string, ref: string, path: string): string {
  return `/api/v1${rawPath(owner, repo, ref, path)}`;
}

export const shortSha = (sha: string) => sha.slice(0, 7);

/** The commit's subject line, and the rest of its message. */
export function splitMessage(message: string): { title: string; body: string } {
  const at = message.indexOf("\n");
  if (at === -1) return { title: message.trim(), body: "" };
  return { title: message.slice(0, at).trim(), body: message.slice(at + 1).trim() };
}

/** `README.md`, `readme`, `Readme.markdown`...: the entry a directory page renders below its listing. */
export function findReadme<T extends { name: string; type: string }>(entries: T[]): T | undefined {
  const rank = (name: string) => {
    const n = name.toLowerCase();
    if (n === "readme.md") return 0;
    if (n === "readme.markdown" || n === "readme") return 1;
    return n === "readme.txt" ? 2 : -1;
  };
  return entries
    .filter((e) => e.type === "blob" && rank(e.name) >= 0)
    .sort((a, b) => rank(a.name) - rank(b.name))[0];
}

/** Directories first, then files, each by name. */
export function sortEntries<T extends { name: string; type: string }>(entries: T[]): T[] {
  const dir = (e: T) => (e.type === "blob" ? 1 : 0);
  return [...entries].sort((a, b) => dir(a) - dir(b) || a.name.localeCompare(b.name));
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

export const IMAGE_TYPES = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

export function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const at = base.lastIndexOf(".");
  return at <= 0 ? "" : base.slice(at + 1).toLowerCase();
}

export const isImage = (name: string) => IMAGE_TYPES.has(extensionOf(name));
export const isMarkdown = (name: string) => ["md", "markdown"].includes(extensionOf(name));

/** True when the first 8000 bytes hold a NUL: git's own heuristic for "binary". */
export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** Files above this size aren't fetched for display; the page offers the raw download instead. */
export const MAX_VIEW_BYTES = 1024 * 1024;

/** `*` within a segment, `**` across segments, `?` one character (the server's branch-protection globs). */
export function matchesBranch(pattern: string, branch: string): boolean {
  if (pattern === branch) return true;
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i++;
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(branch);
}

/** Groups items by local calendar day, keeping order: `[["Sep 18, 2026", [...]], ...]`. */
export function groupByDay<T>(items: T[], dateOf: (item: T) => string): [string, T[]][] {
  const groups: [string, T[]][] = [];
  for (const item of items) {
    const d = new Date(dateOf(item));
    const label = isNaN(d.getTime()) ? "Unknown date" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const last = groups[groups.length - 1];
    if (last && last[0] === label) last[1].push(item);
    else groups.push([label, [item]]);
  }
  return groups;
}

export interface LineRange {
  from: number;
  to: number;
}

/** `#L5` or `#L5-L9` (also `#L9-L5`) -> a line range; anything else -> null. */
export function parseLineHash(hash: string): LineRange | null {
  const m = /^#?L(\d+)(?:-L?(\d+))?$/.exec(hash);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  if (a < 1 || b < 1) return null;
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

export function lineHash(range: LineRange): string {
  return range.from === range.to ? `#L${range.from}` : `#L${range.from}-L${range.to}`;
}
