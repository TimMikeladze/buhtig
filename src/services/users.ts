import type { Database } from "bun:sqlite";
import { isValidOwner } from "../git/exec.ts";
import { ServiceError } from "./errors.ts";
import { isReservedName } from "./names.ts";

export const MIN_PASSWORD_LENGTH = 8;
const DUMMY_PASSWORD_HASH = "$argon2id$v=19$m=65540,t=2,p=1$qAdKLRZJPVqSzPKqJVFjkQ$HkEwAhIobhfI7fQyKsKQ/ArvKJ8HiXDMXTc+nf8SJn8";

export interface User {
  id: number;
  username: string;
  email: string;
  is_admin: boolean;
  created_at: string;
}

interface UserRow {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  is_admin: number;
  created_at: string;
}

function toUser(row: UserRow): User {
  return { id: row.id, username: row.username, email: row.email, is_admin: row.is_admin === 1, created_at: row.created_at };
}

export interface NewUser {
  username: string;
  email: string;
  password: string;
  isAdmin?: boolean;
}

export async function createUser(db: Database, input: NewUser): Promise<User> {
  if (!isValidOwner(input.username)) {
    throw new ServiceError("invalid", "username must be 1-39 characters: letters, digits, '-' and '_', starting with a letter or digit");
  }
  if (isReservedName(input.username)) {
    throw new ServiceError("conflict", `username ${input.username} is reserved`);
  }
  if (!/^[^\s@]+@[^\s@]+$/.test(input.email)) throw new ServiceError("invalid", "email is not valid");
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new ServiceError("invalid", `password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (getUserByUsername(db, input.username)) throw new ServiceError("conflict", `username ${input.username} is taken`);
  if (db.query("SELECT 1 FROM orgs WHERE name = ?").get(input.username)) throw new ServiceError("conflict", `username ${input.username} is taken`);
  if (db.query("SELECT 1 FROM users WHERE email = ?").get(input.email)) {
    throw new ServiceError("conflict", `email ${input.email} is already in use`);
  }
  const hash = await Bun.password.hash(input.password, { algorithm: "argon2id" });
  const row = db
    .query<UserRow, [string, string, string, number]>(
      "INSERT INTO users (username, email, password_hash, is_admin) VALUES (?, ?, ?, ?) RETURNING *",
    )
    .get(input.username, input.email, hash, input.isAdmin ? 1 : 0);
  return toUser(row as UserRow);
}

export function getUserById(db: Database, id: number): User | null {
  const row = db.query<UserRow, [number]>("SELECT * FROM users WHERE id = ?").get(id);
  return row ? toUser(row) : null;
}

export function getUserByUsername(db: Database, username: string): User | null {
  const row = db.query<UserRow, [string]>("SELECT * FROM users WHERE username = ?").get(username);
  return row ? toUser(row) : null;
}

/** Checks a username/password pair; null when the user is unknown or the password is wrong. */
export async function verifyPassword(db: Database, username: string, password: string): Promise<User | null> {
  const row = db.query<UserRow, [string]>("SELECT * FROM users WHERE username = ?").get(username);

  if (!row) {
    await Bun.password.verify(password, DUMMY_PASSWORD_HASH);
    return null;
  }

  const ok = await Bun.password.verify(password, row.password_hash);
  return ok ? toUser(row) : null;
}
