import type { Database } from "bun:sqlite";
import { permissionFor, type Repo } from "./repos.ts";
import type { User } from "./users.ts";

/** Query side of universal search; the index lives in search-index.ts. Design: docs/search-spec.md. */

export interface SearchRepo {
  repo: Repo;
  permission: string;
}

export interface SearchIssue {
  repo: string;
  number: number;
  kind: "issue" | "pull";
  title: string;
  state: string;
}

export interface SearchCode {
  repository: string;
  path: string;
  language: string;
  /** The query's term with context, the first match in the file. */
  fragment: string;
}

// ---- qualifier parsing ----

export interface ParsedQuery {
  /** Free-text terms for FTS MATCH (already quoted-safe). */
  match: string;
  type?: string;
  repo?: { owner: string; name: string };
  state?: string;
  label?: string;
  author?: string;
  assignee?: string;
  milestone?: string;
  path?: string;
  language?: string;
  number?: number;
  /** Search scope: "github", "here", or undefined for both. */
  source?: "github" | "here";
}

const QUALIFIERS = new Set(["type", "repo", "state", "label", "labels", "author", "assignee", "milestone", "path", "language", "lang", "is", "number", "in", "src", "source"]);

/** GitHub's qualifier syntax. Unknown qualifiers stay literal terms — never an error. */
export function parseQuery(raw: string): ParsedQuery {
  const out: ParsedQuery = { match: "" };
  const terms: string[] = [];
  for (const token of raw.match(/"[^"]*"|\S+/g) ?? []) {
    const m = /^(\w+):(.*)$/.exec(token);
    if (m && m[1] && m[2]) {
      const key = m[1];
      const v = m[2].replace(/^"|"$/g, "");
      if (!v) continue;
      switch (key) {
        case "type": out.type = v.toLowerCase(); continue;
        case "repo": {
          const [owner, name] = v.split("/");
          if (owner && name) out.repo = { owner, name };
          continue;
        }
        case "state":
        case "is": {
          const s = v.toLowerCase();
          if (key === "is" && (s === "merged" || s === "open" || s === "closed")) out.state = out.state ?? s;
          else if (key === "state") out.state = s;
          else if (key === "is") terms.push(token);
          continue;
        }
        case "label": case "labels": out.label = v; continue;
        case "author": out.author = v; continue;
        case "assignee": out.assignee = v; continue;
        case "milestone": out.milestone = v; continue;
        case "path": out.path = v; continue;
        case "language": case "lang": out.language = v.toLowerCase(); continue;
        case "number": {
          const n = Number(v);
          if (Number.isInteger(n) && n > 0) out.number = n;
          continue;
        }
        case "src": case "source": {
          const s = v.toLowerCase();
          if (s === "github" || s === "here") out.source = s;
          continue;
        }
        default:
          if (QUALIFIERS.has(key)) continue;
      }
    }
    terms.push(token);
  }
  // FTS MATCH syntax: each bare term is quoted (no MATCH operators) and prefix-matched (`*`),
  // so "nin" finds "nina" the way GitHub's search does.
  out.match = terms.map((t) => `"${t.replace(/"/g, "")}"*`).join(" ");
  return out;
}

// ---- the readable-repo cache ----

interface ReadableSet {
  ids: Set<number>;
  all: boolean;
  at: number;
}

const readableCache = new Map<string, ReadableSet>();
const READABLE_TTL_MS = 30_000;

/**
 * The repo ids the caller can read. Small by design (buhtig is private-by-default), so a full scan
 * with permissionFor — through the same pure permission module as everything else — is the cache fill.
 */
export function readableRepos(db: Database, user: User | null): ReadableSet {
  const key = user ? `u:${user.id}` : "anon";
  const hit = readableCache.get(key);
  if (hit && Date.now() - hit.at < READABLE_TTL_MS) return hit;
  const repos = db.query<Repo, []>(
    `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
       CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
     FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id`,
  ).all();
  const ids = new Set<number>();
  for (const repo of repos) if (permissionFor(db, user, repo) !== "none") ids.add(repo.id);
  const fresh = { ids, all: ids.size === repos.length, at: Date.now() };
  readableCache.set(key, fresh);
  return fresh;
}

export function invalidateReadableCache(): void {
  readableCache.clear();
}

function repoFilter(readable: ReadableSet, repoId: number | null): string {
  // Global rows (users, orgs, user projects) are always visible; repo rows must be readable.
  if (readable.all) return "TRUE";
  const ids = [...readable.ids].join(",");
  // Parenthesised: this string is AND-ed into WHERE clauses, and the OR must not leak out.
  return repoId === null ? `(repo_id IS NULL OR repo_id IN (${ids || "-1"}))` : `repo_id IN (${ids || "-1"})`;
}

// ---- local searches ----

interface TextHit {
  kind: string;
  item_id: string;
  repo_id: number | null;
  number: number | null;
  title: string;
  state: string | null;
  author: string | null;
}

function textWhere(db: Database, parsed: ParsedQuery, user: User | null, kinds: string[]): { where: string; args: (string | number)[] } {
  const where: string[] = ["kind IN (" + kinds.map(() => "?").join(",") + ")"];
  const args: (string | number)[] = [...kinds];
  if (parsed.repo) {
    const id = db.query<{ id: number }, [string, string, string]>(
      `SELECT r.id FROM repos r WHERE r.name = ? COLLATE NOCASE
        AND (r.owner_user_id IN (SELECT id FROM user WHERE username = ? COLLATE NOCASE)
          OR r.owner_org_id IN (SELECT id FROM organization WHERE slug = ? COLLATE NOCASE))`,
    ).get(parsed.repo.name, parsed.repo.owner, parsed.repo.owner)?.id;
    where.push("repo_id = ?");
    args.push(id ?? -1);
  } else {
    where.push(repoFilter(readableRepos(db, user), null));
  }
  if (parsed.state) {
    where.push("state = ?");
    args.push(parsed.state);
  }
  if (parsed.author) {
    where.push("author = ?");
    args.push(parsed.author);
  }
  if (parsed.label) {
    // instr, not LIKE: LIKE on an FTS5 unindexed column never matches in bun's SQLite.
    where.push("instr(labels, ?) > 0");
    args.push(`,${parsed.label},`);
  }
  if (parsed.assignee) {
    where.push("assignees = ?");
    args.push(parsed.assignee);
  }
  if (parsed.milestone) {
    where.push("milestone = ?");
    args.push(parsed.milestone);
  }
  if (parsed.number) {
    where.push("number = ?");
    args.push(parsed.number);
  }
  return { where: where.join(" AND "), args };
}

function repoNameOf(db: Database, repoId: number | null): string {
  if (repoId === null) return "";
  const row = db.query<{ owner: string; name: string }, [number]>(
    `SELECT COALESCE(u.displayUsername, u.username, o.slug) AS owner, r.name FROM repos r
     LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id WHERE r.id = ?`,
  ).get(repoId);
  return row ? `${row.owner}/${row.name}` : "";
}

/** The MATCH ? part (and its argument) only when there is free text; qualifier-only queries skip it. */
function matchClause(match: string): { sql: string; arg?: string } {
  return match ? { sql: "search_text MATCH ? AND ", arg: match } : { sql: "" };
}

/** Issues and pull requests. */
export function searchIssues(db: Database, user: User | null, parsed: ParsedQuery, limit = 50): SearchIssue[] {
  const { where, args } = textWhere(db, parsed, user, ["issue", "pull"]);
  const m = matchClause(parsed.match);
  const rows = db.query<TextHit, (string | number)[]>(
    `SELECT kind, item_id, repo_id, number, title, state FROM search_text WHERE ${m.sql}${where}
     ORDER BY bm25(search_text) LIMIT ?`,
  ).all(...(m.arg ? [m.arg] : []), ...args, limit * 2);
  const out: SearchIssue[] = [];
  for (const r of rows) {
    out.push({ repo: repoNameOf(db, r.repo_id), number: r.number ?? 0, kind: r.kind as "issue" | "pull", title: r.title, state: r.state ?? "open" });
    if (out.length >= limit) break;
  }
  return out;
}

/** Repositories by name, description, topics. */
export function searchRepos(db: Database, user: User | null, parsed: ParsedQuery, limit = 50): SearchRepo[] {
  const { where, args } = textWhere(db, parsed, user, ["repo"]);
  const m = matchClause(parsed.match);
  const rows = db.query<{ item_id: string }, (string | number)[]>(
    `SELECT item_id FROM search_text WHERE ${m.sql}${where} ORDER BY bm25(search_text) LIMIT ?`,
  ).all(...(m.arg ? [m.arg] : []), ...args, limit);
  const out: SearchRepo[] = [];
  for (const r of rows) {
    const repo = db.query<Repo, [number]>(
      `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
         CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
       FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id WHERE r.id = ?`,
    ).get(Number(r.item_id));
    if (repo) out.push({ repo, permission: permissionFor(db, user, repo) });
  }
  return out;
}

export interface SearchOwner {
  name: string;
  kind: "user" | "org";
}

/** Users and orgs by name. */
export function searchOwners(db: Database, parsed: ParsedQuery, limit = 50): SearchOwner[] {
  const m = matchClause(parsed.match);
  const rows = db.query<{ kind: string; title: string }, (string | number)[]>(
    `SELECT kind, title FROM search_text WHERE ${m.sql}kind IN ('user', 'org') ORDER BY bm25(search_text) LIMIT ?`,
  ).all(...(m.arg ? [m.arg] : []), limit);
  return rows.map((r) => ({ name: r.title, kind: r.kind as "user" | "org" }));
}

/** Code hits with a match fragment cut from the stored text (no git round-trip). */
export function searchCode(db: Database, user: User | null, parsed: ParsedQuery, limit = 30): SearchCode[] {
  // Trigram needs at least three characters; a qualifier-only code query is not a thing.
  const needle = parsed.match.replace(/"/g, "").replace(/\*$/, "");
  if (needle.length < 3) return [];
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (parsed.repo) {
    const id = db.query<{ id: number }, [string, string, string]>(
      `SELECT r.id FROM repos r WHERE r.name = ? COLLATE NOCASE
        AND (r.owner_user_id IN (SELECT id FROM user WHERE username = ? COLLATE NOCASE)
          OR r.owner_org_id IN (SELECT id FROM organization WHERE slug = ? COLLATE NOCASE))`,
    ).get(parsed.repo.name, parsed.repo.owner, parsed.repo.owner)?.id;
    where.push("repo_id = ?");
    args.push(id ?? -1);
  } else {
    where.push(repoFilter(readableRepos(db, user), 0));
  }
  if (parsed.path) {
    where.push("substr(path, 1, ?) = ?");
    args.push(parsed.path.length, parsed.path);
  }
  if (parsed.language) {
    where.push("language = ?");
    args.push(parsed.language);
  }
  interface CodeRow {
    repo_id: number;
    path: string;
    language: string;
    text: string;
  }
  const rows = db
    .query<CodeRow, (string | number)[]>(`SELECT repo_id, path, language, text FROM search_code WHERE search_code MATCH ? AND ${where.join(" AND ")} ORDER BY bm25(search_code) LIMIT ?`)
    .all(parsed.match, ...args, limit * 2);
  const out: SearchCode[] = [];
  for (const r of rows) {
    if (!parsed.repo && !readableRepos(db, user).ids.has(r.repo_id)) continue;
    const at = r.text.toLowerCase().indexOf(needle.toLowerCase());
    out.push({
      repository: repoNameOf(db, r.repo_id),
      path: r.path,
      language: r.language,
      fragment: at < 0 ? r.text.slice(0, 100) : r.text.slice(Math.max(0, at - 60), at + needle.length + 60).replace(/\s+/g, " "),
    });
    if (out.length >= limit) break;
  }
  return out;
}
