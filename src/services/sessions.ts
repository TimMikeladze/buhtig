import type { Database } from "bun:sqlite";
import { getUserById, type User } from "./users.ts";

const SESSION_DURATION_DAYS = 30;
const SESSION_TOKEN_LENGTH = 32;

export interface Session {
  user_id: number;
  token_hash: string;
  expires_at: string;
}

interface SessionRow {
  id: number;
  user_id: number;
  token_hash: string;
  expires_at: string;
  created_at: string;
}

async function hashToken(token: string): Promise<string> {
  const bytes = Buffer.from(token);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(db: Database, userId: number): Promise<{ token: string; session: Session }> {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(SESSION_TOKEN_LENGTH)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const tokenHash = await hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  db.query<SessionRow, [number, string, string]>("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)").run(
    userId,
    tokenHash,
    expiresAt,
  );

  return {
    token,
    session: {
      user_id: userId,
      token_hash: tokenHash,
      expires_at: expiresAt,
    },
  };
}

export async function getSessionUser(db: Database, token: string): Promise<User | null> {
  const tokenHash = await hashToken(token);
  const row = db
    .query<SessionRow, [string]>(
      "SELECT * FROM sessions WHERE token_hash = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') LIMIT 1",
    )
    .get(tokenHash);
  if (!row) return null;
  return getUserById(db, row.user_id);
}

export async function deleteSession(db: Database, token: string): Promise<boolean> {
  const tokenHash = await hashToken(token);
  const result = db.query("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  return result.changes > 0;
}

export function cleanExpiredSessions(db: Database): void {
  db.query("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
}
