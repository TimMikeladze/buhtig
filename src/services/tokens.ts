import type { Database } from "bun:sqlite";
import { hashToken, safeEqual } from "../auth/compare.ts";
import { ServiceError } from "./errors.ts";
import type { User } from "./users.ts";

export const TOKEN_PREFIX = "bh_";

export interface Token {
  id: number;
  user_id: number;
  name: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

type TokenRow = Token & { token_hash: string };

const COLUMNS = "id, user_id, name, expires_at, revoked_at, last_used_at, created_at";

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** Parses "30d", "12h", "2w" (units s, m, h, d, w) into milliseconds. */
export function parseDuration(text: string): number {
  const m = /^(\d+)([smhdw])$/.exec(text);
  if (!m || Number(m[1]) === 0) throw new ServiceError("invalid", `invalid duration ${JSON.stringify(text)}: use e.g. 30d, 12h, 2w`);
  return Number(m[1]) * (UNITS[m[2] as string] as number);
}

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return TOKEN_PREFIX + Buffer.from(bytes).toString("hex");
}

export interface NewToken {
  name: string;
  /** ISO timestamp; omit for a token that never expires. */
  expiresAt?: string | null;
}

/** Creates a token. The plaintext is returned here and nowhere else; only its SHA-256 is stored. */
export function createToken(db: Database, userId: number, input: NewToken): { token: string; record: Token } {
  const name = input.name.trim();
  if (!name || name.length > 100) throw new ServiceError("invalid", "token name must be 1-100 characters");
  let expiresAt: string | null = null;
  if (input.expiresAt) {
    const ms = Date.parse(input.expiresAt);
    if (Number.isNaN(ms)) throw new ServiceError("invalid", "expires_at is not a valid timestamp");
    if (ms <= Date.now()) throw new ServiceError("invalid", "expires_at must be in the future");
    expiresAt = new Date(ms).toISOString();
  }
  const token = generateToken();
  const record = db
    .query<Token, [number, string, string, string | null]>(
      `INSERT INTO tokens (user_id, name, token_hash, expires_at) VALUES (?, ?, ?, ?) RETURNING ${COLUMNS}`,
    )
    .get(userId, name, hashToken(token), expiresAt);
  return { token, record: record as Token };
}

export function listTokens(db: Database, userId: number): Token[] {
  return db.query<Token, [number]>(`SELECT ${COLUMNS} FROM tokens WHERE user_id = ? ORDER BY id`).all(userId);
}

/** Revokes one of the user's tokens (idempotent). Throws not_found for someone else's or a missing token. */
export function revokeToken(db: Database, userId: number, tokenId: number): Token {
  const row = db
    .query<Token, [number, number]>(
      `UPDATE tokens SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       WHERE id = ? AND user_id = ? RETURNING ${COLUMNS}`,
    )
    .get(tokenId, userId);
  if (!row) throw new ServiceError("not_found", "token not found");
  return row;
}

export interface TokenAuth {
  user: User;
  tokenId: number;
}

/** Resolves a plaintext token to its user; null when unknown, revoked or expired. Records last use. */
export function authenticateToken(db: Database, plaintext: string, now: number = Date.now()): TokenAuth | null {
  const hash = hashToken(plaintext);
  const row = db.query<TokenRow, [string]>("SELECT * FROM tokens WHERE token_hash = ?").get(hash);
  if (!row || !safeEqual(row.token_hash, hash)) return null;
  if (row.revoked_at) return null;
  if (row.expires_at && Date.parse(row.expires_at) <= now) return null;
  const user = db
    .query<{ id: number; username: string; email: string; is_admin: number; created_at: string }, [number]>(
      "SELECT id, username, email, is_admin, created_at FROM users WHERE id = ?",
    )
    .get(row.user_id);
  if (!user) return null;
  db.query("UPDATE tokens SET last_used_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.id);
  return { user: { ...user, is_admin: user.is_admin === 1 }, tokenId: row.id };
}
