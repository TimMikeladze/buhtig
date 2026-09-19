import { Database } from "bun:sqlite";
import { migrations as allMigrations, type Migration } from "./migrations.ts";
import { cleanExpiredSessions } from "../services/sessions.ts";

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

/** Opens (creating if needed) the SQLite database with WAL and foreign keys on, and migrates it. Use ":memory:" for a throwaway db. */
export function openDb(path: string, list: Migration[] = allMigrations): Database {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  runMigrations(db, list);
  cleanExpiredSessions(db);
  return db;
}
