// Command palette logic: matching, ranking and the repo a URL is inside. Pure, so it is tested without a DOM.

/** First path segments that are app pages, never a repo owner. */
const RESERVED = new Set(["orgs", "settings", "admin", "new", "search", "invitations", "projects", "login", "api", "assets"]);

/** `/acme/hello/issues/3` -> acme/hello; app pages and owner pages -> null. */
export function repoFromPath(pathname: string): { owner: string; repo: string } | null {
  const [owner, repo] = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (!owner || !repo || RESERVED.has(owner)) return null;
  return { owner, repo };
}

/**
 * How well `query` matches `text`, higher is better, -1 for no match. Prefix beats word start beats substring beats
 * subsequence; shorter texts win ties so `hello` ranks above `hello-world` for "hel".
 */
export function matchScore(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const lengthBonus = 1 / (1 + t.length);
  if (t.startsWith(q)) return 400 + lengthBonus;
  const at = t.indexOf(q);
  if (at > 0 && /[\s/\-_.#]/.test(t[at - 1]!)) return 300 + lengthBonus;
  if (at > 0) return 200 + lengthBonus;
  let i = 0;
  let gaps = 0;
  for (const ch of t) {
    if (i < q.length && ch === q[i]) i++;
    else if (i > 0 && i < q.length) gaps++;
  }
  return i === q.length ? 100 - Math.min(gaps, 99) + lengthBonus : -1;
}

/** Items that match, best first; with no query, the input order. */
export function rank<T>(items: T[], query: string, text: (item: T) => string): T[] {
  if (!query.trim()) return items;
  return items
    .map((item, i) => ({ item, i, s: matchScore(text(item), query) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

/** What typing a path-like query jumps to: `owner/repo` or a bare owner name. Spaces mean it's a search, not a jump. */
export function jumpTarget(query: string): string | null {
  const raw = query.trim();
  if (!raw || /\s/.test(raw)) return null;
  const parts = raw.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return null;
  if (parts.some((p) => !/^[A-Za-z0-9][\w.-]*$/.test(p))) return null;
  return "/" + parts.map(encodeURIComponent).join("/");
}
