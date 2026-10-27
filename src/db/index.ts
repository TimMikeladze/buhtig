import { Database } from "bun:sqlite";
import { createAuth, type Auth, type AuthConfig } from "../auth/better-auth.ts";
import { migrations as allMigrations, type Migration } from "./migrations.ts";
import { dirname } from "node:path";
import { migrateRepoStorage } from "../git/storage.ts";

export type { Migration };

/** Applies pending migrations in id order, each in its own transaction, recording them in `migrations`. Returns the ids applied. */
export function runMigrations(db: Database, list: Migration[] = allMigrations): number[] {
  db.run(`CREATE TABLE IF NOT EXISTS migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);
  const done = new Set(db.query<{ id: number }, []>("SELECT id FROM migrations").all().map((r) => r.id));
  const applied: number[] = [];
  for (const m of [...list].sort((a, b) => a.id - b.id)) {
    if (done.has(m.id)) continue;
    db.transaction(() => {
      db.run(m.sql);
      db.query("INSERT INTO migrations (id, name) VALUES (?, ?)").run(m.id, m.name);
    })();
    applied.push(m.id);
  }
  return applied;
}

/** Opens (creating if needed) the SQLite database with WAL and foreign keys on, and applies buhtig's own migrations. */
export function openDb(path: string, list: Migration[] = allMigrations): Database {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  runMigrations(db, list);
  return db;
}

/**
 * The whole data layer: buhtig's tables plus Better Auth's (users, sessions, orgs, teams), in one file.
 * Better Auth's migrator runs second because buhtig's tables only reference its tables, never the other way around.
 */
export async function openData(path: string, cfg: AuthConfig = {}): Promise<{ db: Database; auth: Auth }> {
  const db = openDb(path);
  try {
    const auth = await createAuth(db, cfg);
    if (path !== ":memory:") await migrateRepoStorage(db, dirname(path));
    return { db, auth };
  } catch (err) {
    db.close();
    throw err;
  }
}
