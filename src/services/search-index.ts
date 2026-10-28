import type { Database } from "bun:sqlite";
import { git } from "../git/exec.ts";
import { treeEntries } from "../git/tree.ts";
import { repoDir, type Repo } from "./repos.ts";

/**
 * The FTS5 side of universal search (design: docs/search-spec.md). Two indexes — trigram for code,
 * stemmed words for prose — plus side tables that map logical ids to FTS rowids so upserts are
 * plain DELETE + INSERT. Everything is created here, outside the migration list, because FTS
 * tables rebuild from source data anyway: a schema bump just drops and reindexes.
 */

const SCHEMA_VERSION = "1";

export interface TextDoc {
  kind: "issue" | "pull" | "repo" | "user" | "org" | "project" | "milestone" | "label";
  /** The row this document is: issues.id, repos.id, project id, user/org id, label id. */
  item_id: string;
  repo_id: number | null;
  title: string;
  body: string;
  number?: number;
  state?: string;
  author?: string;
  /** `,name,name,` — comma-padded so `label:x` matches whole labels with LIKE. */
  labels?: string;
  assignees?: string;
  milestone?: string;
  updated_at?: string;
}

/** Creates the FTS tables when missing; drops and flags a rebuild when the schema version moves. */
export function ensureSearch(db: Database): boolean {
  db.run(`CREATE TABLE IF NOT EXISTS search_text_ids (kind TEXT NOT NULL, item_id TEXT NOT NULL, rowid INTEGER NOT NULL, PRIMARY KEY (kind, item_id))`);
  db.run(`CREATE TABLE IF NOT EXISTS search_code_ids (repo_id INTEGER NOT NULL, path TEXT NOT NULL, rowid INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY (repo_id, path))`);
  const version = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("search_schema_version")?.value;
  if (version === SCHEMA_VERSION) return false;
  if (version) {
    // Old shape: drop everything, rebuild below.
    db.transaction(() => {
      for (const t of ["search_text", "search_code", "search_text_ids", "search_code_ids"]) db.run(`DROP TABLE IF EXISTS ${t}`);
      db.run("DELETE FROM settings WHERE key = 'search_schema_version'");
    })();
  }
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS search_text USING fts5(title, body,
    tokenize='porter unicode61 remove_diacritics 2',
    kind UNINDEXED, item_id UNINDEXED, repo_id UNINDEXED, number UNINDEXED, state UNINDEXED, author UNINDEXED,
    labels UNINDEXED, assignees UNINDEXED, milestone UNINDEXED, updated_at UNINDEXED)`);
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS search_code USING fts5(text, tokenize='trigram',
    repo_id UNINDEXED, path UNINDEXED, language UNINDEXED, size UNINDEXED)`);
  db.run(`CREATE TABLE IF NOT EXISTS search_text_ids (kind TEXT NOT NULL, item_id TEXT NOT NULL, rowid INTEGER NOT NULL, PRIMARY KEY (kind, item_id))`);
  db.run(`CREATE TABLE IF NOT EXISTS search_code_ids (repo_id INTEGER NOT NULL, path TEXT NOT NULL, rowid INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY (repo_id, path))`);
  db.query("INSERT OR REPLACE INTO settings (key, value) VALUES ('search_schema_version', ?)").run(SCHEMA_VERSION);
  return true; // caller should reindex
}

// ---- prose ----

export function indexText(db: Database, doc: TextDoc): void {
  const key = db.query<{ rowid: number }, [string, string]>("SELECT rowid FROM search_text_ids WHERE kind = ? AND item_id = ?").get(doc.kind, doc.item_id);
  db.transaction(() => {
    if (key) {
      db.query("DELETE FROM search_text WHERE rowid = ?").run(key.rowid);
      db.query("DELETE FROM search_text_ids WHERE rowid = ?").run(key.rowid);
    }
    const res = db
      .query(`INSERT INTO search_text (title, body, kind, item_id, repo_id, number, state, author, labels, assignees, milestone, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(doc.title, doc.body, doc.kind, doc.item_id, doc.repo_id, doc.number ?? null, doc.state ?? null, doc.author ?? null, doc.labels ?? null, doc.assignees ?? null, doc.milestone ?? null, doc.updated_at ?? null);
    db.query("INSERT OR REPLACE INTO search_text_ids (kind, item_id, rowid) VALUES (?, ?, ?)").run(doc.kind, doc.item_id, Number(res.lastInsertRowid));
  })();
}

export function unindexText(db: Database, kind: TextDoc["kind"], itemId: string): void {
  const key = db.query<{ rowid: number }, [string, string]>("SELECT rowid FROM search_text_ids WHERE kind = ? AND item_id = ?").get(kind, itemId);
  if (!key) return;
  db.transaction(() => {
    db.query("DELETE FROM search_text WHERE rowid = ?").run(key.rowid);
    db.query("DELETE FROM search_text_ids WHERE rowid = ?").run(key.rowid);
  })();
}

/** Everything belonging to a repo (issues, code, the repo row) — called when a repo is deleted. */
export function unindexRepo(db: Database, repoId: number): void {
  db.transaction(() => {
    for (const r of db.query<{ rowid: number }, [number]>("SELECT rowid FROM search_text_ids st JOIN search_text f ON f.rowid = st.rowid WHERE f.repo_id = ?").all(repoId)) {
      db.query("DELETE FROM search_text WHERE rowid = ?").run(r.rowid);
      db.query("DELETE FROM search_text_ids WHERE rowid = ?").run(r.rowid);
    }
    for (const r of db.query<{ rowid: number }, [number]>("SELECT rowid FROM search_code_ids WHERE repo_id = ?").all(repoId)) {
      db.query("DELETE FROM search_code WHERE rowid = ?").run(r.rowid);
    }
    db.query("DELETE FROM search_code_ids WHERE repo_id = ?").run(repoId);
  })();
}

// ---- code ----

const MAX_BLOB = 512 * 1024;
const MAX_INDEX_BYTES = 32 * 1024 * 1024;
const MAX_INDEX_FILES = 20000;
const VENDORED = [/^node_modules\//, /^vendor\//, /^dist\//, /^build\//, /\.min\.(js|css)$/, /\.map$/, /(^|\/)package-lock\.json$/, /(^|\/)yarn\.lock$/, /(^|\/)pnpm-lock\.yaml$/, /(^|\/)go\.sum$/, /\.(png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|tar|zst|woff2?|ttf|mp4|mp3)$/i];

const LANGUAGES: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cs: "csharp", swift: "swift",
  sh: "shell", bash: "shell", zsh: "shell", md: "markdown", json: "json",
  yml: "yaml", yaml: "yaml", toml: "toml", sql: "sql", css: "css", html: "html",
  php: "php", lua: "lua", dart: "dart", scala: "scala", ex: "elixir", exs: "elixir",
  erl: "erlang", hs: "haskell", clj: "clojure", vim: "vim", xml: "xml", txt: "text",
};

const languageOf = (path: string): string => LANGUAGES[path.split(".").pop()?.toLowerCase() ?? ""] ?? "";

export interface CodeFile {
  path: string;
  text: string;
}

function indexable(file: CodeFile): boolean {
  return file.text.length <= MAX_BLOB && !VENDORED.some((re) => re.test(file.path)) && !file.text.slice(0, 8192).includes("\0");
}

function clearCode(db: Database, repoId: number): void {
  for (const row of db.query<{ rowid: number }, [number]>("SELECT rowid FROM search_code_ids WHERE repo_id = ?").all(repoId)) {
    db.query("DELETE FROM search_code WHERE rowid = ?").run(row.rowid);
  }
  db.query("DELETE FROM search_code_ids WHERE repo_id = ?").run(repoId);
}

function insertCode(db: Database, repoId: number, file: CodeFile): void {
  const res = db.query("INSERT INTO search_code (text, repo_id, path, language, size) VALUES (?, ?, ?, ?, ?)").run(file.text, repoId, file.path, languageOf(file.path), file.text.length);
  db.query("INSERT OR REPLACE INTO search_code_ids (repo_id, path, rowid, sha) VALUES (?, ?, ?, '')").run(repoId, file.path, Number(res.lastInsertRowid));
}

/**
 * Replaces one repo's code index with `files` (from the default branch tip). Called with a delta
 * by the push listener and with the full tree by the reindexer.
 */
export function indexCode(db: Database, repoId: number, files: CodeFile[]): void {
  db.transaction(() => {
    clearCode(db, repoId);
    for (const file of files) if (indexable(file)) insertCode(db, repoId, file);
  })();
}

/** Stream tree metadata so paths and excluded blob contents never accumulate in memory. */
async function* treeBlobs(dir: string, commit: string): AsyncGenerator<{ path: string; sha: string; size: number }> {
  for await (const entry of treeEntries(dir, commit, { recursive: true })) {
    const { path, sha, size } = entry;
    if (entry.type !== "blob" || !/^(100644|100755)$/.test(entry.mode) || size === null || !Number.isSafeInteger(size) || size < 0 || size > MAX_BLOB || VENDORED.some((re) => re.test(path))) continue;
    yield { path, sha, size };
  }
}

const indexing = new WeakMap<Database, Map<number, Promise<number>>>();
const stopped = new WeakSet<Database>();

/** Index at most 20000 regular blobs and 32 MiB of input from the default branch tip. */
export function indexRepoCode(db: Database, dataDir: string, repo: Repo): Promise<number> {
  if (stopped.has(db)) return Promise.resolve(0);
  let repos = indexing.get(db);
  if (!repos) {
    repos = new Map();
    indexing.set(db, repos);
  }
  const previous = repos.get(repo.id) ?? Promise.resolve(0);
  const pass = previous.catch(() => 0).then(() => replaceRepoCode(db, dataDir, repo));
  repos.set(repo.id, pass);
  const clear = () => { if (repos.get(repo.id) === pass) repos.delete(repo.id); };
  void pass.then(clear, clear);
  return pass;
}

async function replaceRepoCode(db: Database, dataDir: string, repo: Repo): Promise<number> {
  const dir = repoDir(dataDir, repo);
  db.transaction(() => clearCode(db, repo.id))();
  let bytes = 0;
  let read = 0;
  let indexed = 0;
  for await (const blob of treeBlobs(dir, `refs/heads/${repo.default_branch}`)) {
    if (read >= MAX_INDEX_FILES || bytes + blob.size > MAX_INDEX_BYTES) break;
    read++;
    bytes += blob.size;
    const res = await git(["cat-file", "blob", blob.sha], { cwd: dir }).catch(() => null);
    if (!res || res.code !== 0) continue;
    const file = { path: blob.path, text: res.stdout };
    if (!indexable(file)) continue;
    db.transaction(() => insertCode(db, repo.id, file))();
    indexed++;
  }
  return indexed;
}

/** Full rebuild of both indexes from the source tables and default-branch trees. */
export async function reindexAll(db: Database, dataDir: string): Promise<{ prose: number; code: number }> {
  const repos = db.query<Repo, []>(
    `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
       CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
     FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id`,
  ).all();
  let prose = 0;
  for (const u of db.query<{ id: string; displayUsername: string | null; username: string; createdAt: string }, []>("SELECT id, displayUsername, username, createdAt FROM user").all()) {
    indexText(db, { kind: "user", item_id: u.id, repo_id: null, title: u.displayUsername || u.username, body: "", updated_at: u.createdAt });
    prose++;
  }
  for (const o of db.query<{ id: string; slug: string; name: string; createdAt: string }, []>("SELECT id, slug, name, createdAt FROM organization").all()) {
    indexText(db, { kind: "org", item_id: o.id, repo_id: null, title: o.slug, body: o.name ?? "", updated_at: o.createdAt });
    prose++;
  }
  let code = 0;
  for (const repo of repos) {
    indexText(db, { kind: "repo", item_id: String(repo.id), repo_id: repo.id, title: repo.name, body: repo.description, updated_at: repo.created_at });
    prose++;
    const issues = db.query<{ id: number }, [number]>("SELECT id FROM issues WHERE repo_id = ?").all(repo.id);
    for (const i of issues) {
      indexIssueRow(db, i.id);
      prose++;
    }
    for (const l of db.query<{ id: number; name: string; description: string }, [number]>("SELECT id, name, description FROM labels WHERE repo_id = ?").all(repo.id)) {
      indexText(db, { kind: "label", item_id: String(l.id), repo_id: repo.id, title: l.name, body: l.description });
      prose++;
    }
    for (const m of db.query<{ id: number; title: string; description: string; number: number; state: string }, [number]>("SELECT id, title, description, number, state FROM milestones WHERE repo_id = ?").all(repo.id)) {
      indexText(db, { kind: "milestone", item_id: String(m.id), repo_id: repo.id, title: m.title, body: m.description, number: m.number, state: m.state });
      prose++;
    }
    for (const p of db.query<{ id: number; title: string; short_description: string; repo_id: number | null }, [number]>("SELECT id, title, short_description, repo_id FROM projects WHERE repo_id = ?").all(repo.id)) {
      indexText(db, { kind: "project", item_id: String(p.id), repo_id: p.repo_id, title: p.title, body: p.short_description });
      prose++;
    }
    code += await indexRepoCode(db, dataDir, repo).catch(() => 0);
  }
  for (const p of db.query<{ id: number; title: string; short_description: string }, []>("SELECT id, title, short_description FROM projects WHERE repo_id IS NULL").all()) {
    indexText(db, { kind: "project", item_id: String(p.id), repo_id: null, title: p.title, body: p.short_description });
    prose++;
  }
  return { prose, code };
}

// ---- issue documents (the shape most writes reindex) ----

interface IssueIndexRow {
  id: number;
  repo_id: number;
  number: number;
  kind: "issue" | "pull";
  title: string;
  body: string;
  state: "open" | "closed";
  author_id: string | null;
  milestone_id: number | null;
  created_at: string;
  updated_at: string;
  merged?: number;
}

/** Indexes one issue/pull (with its comments folded into the body) from its row id. */
export function indexIssueRow(db: Database, issueId: number): void {
  const row = db.query<IssueIndexRow, [number]>("SELECT i.*, COALESCE(p.merged, 0) AS merged FROM issues i LEFT JOIN pulls p ON p.issue_id = i.id WHERE i.id = ?").get(issueId);
  if (!row) {
    unindexText(db, "issue", String(issueId));
    unindexText(db, "pull", String(issueId));
    return;
  }
  const comments = db.query<{ body: string }, [number]>("SELECT body FROM comments WHERE issue_id = ? ORDER BY id").all(issueId).map((c) => c.body);
  const labels = db.query<{ name: string }, [number]>("SELECT l.name FROM labels l JOIN issue_labels il ON il.label_id = l.id WHERE il.issue_id = ? ORDER BY l.name").all(issueId).map((l) => l.name);
  const assignees = db.query<{ displayUsername: string | null; username: string }, [number]>("SELECT u.displayUsername, u.username FROM user u JOIN issue_assignees ia ON ia.user_id = u.id WHERE ia.issue_id = ? ORDER BY u.username").all(issueId).map((u) => u.displayUsername || u.username);
  const author = row.author_id ? (db.query<{ username: string }, [string]>("SELECT COALESCE(displayUsername, username) AS username FROM user WHERE id = ?").get(row.author_id)?.username ?? null) : null;
  const milestone = row.milestone_id ? (db.query<{ title: string }, [number]>("SELECT title FROM milestones WHERE id = ?").get(row.milestone_id)?.title ?? null) : null;
  indexText(db, {
    kind: row.kind,
    item_id: String(row.id),
    repo_id: row.repo_id,
    title: row.title,
    // Comments fold into the indexed body (GitHub matches them too); capped so a huge thread can't balloon the row.
    body: [row.body, ...comments].join("\n").slice(0, 65536),
    number: row.number,
    state: row.merged ? "merged" : row.state,
    author: author ?? undefined,
    labels: labels.length ? `,${labels.join(",")},` : undefined,
    assignees: assignees.join(",") || undefined,
    milestone: milestone ?? undefined,
    updated_at: row.updated_at,
  });
}

// ---- push-driven code updates ----

const pending = new WeakMap<Database, Map<number, ReturnType<typeof setTimeout>>>();

/**
 * Queues a code reindex of the repo's default branch (1 s debounce, so a multi-ref push is one
 * pass). Only pushes that moved the default branch matter — code search is default-branch only.
 */
export function queueCodeIndex(db: Database, dataDir: string, repo: Repo): void {
  if (stopped.has(db)) return;
  let repos = pending.get(db);
  if (!repos) {
    repos = new Map();
    pending.set(db, repos);
  }
  const existing = repos.get(repo.id);
  if (existing) clearTimeout(existing);
  repos.set(
    repo.id,
    setTimeout(() => {
      repos.delete(repo.id);
      void indexRepoCode(db, dataDir, repo).catch((err) => console.error(`code index failed for ${repo.owner}/${repo.name}:`, err));
    }, 1000),
  );
}

/** Cancel scheduled work and drain active passes before the server closes this database. */
export async function stopCodeIndex(db: Database): Promise<void> {
  stopped.add(db);
  for (const timer of pending.get(db)?.values() ?? []) clearTimeout(timer);
  pending.delete(db);
  await Promise.allSettled(indexing.get(db)?.values() ?? []);
}

/** Row counts per index, for the admin stats endpoint. */
export function searchStats(db: Database): Record<string, number> {
  const text = (db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM search_text").get() as { n: number }).n;
  const code = (db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM search_code").get() as { n: number }).n;
  return { text_documents: text, code_files: code, code_queue: pending.get(db)?.size ?? 0 };
}
