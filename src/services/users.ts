import type { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import type { Auth } from "../auth/better-auth.ts";
import { MIN_PASSWORD_LENGTH } from "../auth/better-auth.ts";
import { isValidOwner } from "../git/exec.ts";
import { repoStoragePath } from "../git/storage.ts";
import { ServiceError } from "./errors.ts";
import { isReservedName } from "./names.ts";
import { indexText } from "./search-index.ts";

export { MIN_PASSWORD_LENGTH };

/** buhtig's view of a Better Auth user. `username` is the display spelling; lookups are case-insensitive. */
export interface User {
  id: string;
  username: string;
  email: string;
  is_admin: boolean;
  banned: boolean;
  created_at: string;
}

interface UserRow {
  id: string;
  username: string;
  displayUsername: string | null;
  email: string;
  role: string | null;
  banned: number | null;
  createdAt: string;
}

const SELECT_USER = "SELECT id, username, displayUsername, email, role, banned, createdAt FROM user";

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.displayUsername || row.username,
    email: row.email,
    is_admin: (row.role ?? "").split(",").includes("admin"),
    banned: row.banned === 1,
    created_at: row.createdAt,
  };
}

export function getUserById(db: Database, id: string): User | null {
  const row = db.query<UserRow, [string]>(`${SELECT_USER} WHERE id = ?`).get(id);
  return row ? toUser(row) : null;
}

export function getUserByUsername(db: Database, username: string): User | null {
  const row = db.query<UserRow, [string]>(`${SELECT_USER} WHERE username = ?`).get(username.toLowerCase());
  return row ? toUser(row) : null;
}

export function listUsers(db: Database): User[] {
  return db.query<UserRow, []>(`${SELECT_USER} ORDER BY createdAt`).all().map(toUser);
}

/** Better Auth's runtime context: the adapter, the password hasher and the internal (no-HTTP) writes. */
// biome-ignore lint/suspicious/noExplicitAny: Better Auth's context type is internal.
export async function authContext(auth: Auth): Promise<any> {
  return await (auth as unknown as { $context: Promise<unknown> }).$context;
}

export interface NewUser {
  username: string;
  email: string;
  password: string;
  isAdmin?: boolean;
}

/**
 * Creates a user through Better Auth (sign-up over HTTP is disabled; admins and the CLI come through here).
 * The name rules are buhtig's, because a username is also a repo owner and a URL segment.
 */
export async function createUser(auth: Auth, db: Database, input: NewUser): Promise<User> {
  if (!isValidOwner(input.username)) {
    throw new ServiceError("invalid", "username must be 1-39 characters: letters, digits, '-' and '_', starting with a letter or digit");
  }
  if (isReservedName(input.username)) throw new ServiceError("conflict", `username ${input.username} is reserved`);
  if (!/^[^\s@]+@[^\s@]+$/.test(input.email)) throw new ServiceError("invalid", "email is not valid");
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new ServiceError("invalid", `password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (getUserByUsername(db, input.username)) throw new ServiceError("conflict", `username ${input.username} is taken`);
  if (db.query("SELECT 1 FROM organization WHERE slug = ?").get(input.username.toLowerCase())) {
    throw new ServiceError("conflict", `the name ${input.username} is taken`);
  }
  if (db.query("SELECT 1 FROM user WHERE email = ? COLLATE NOCASE").get(input.email)) {
    throw new ServiceError("conflict", `email ${input.email} is already in use`);
  }

  const ctx = await authContext(auth);
  const hash = await ctx.password.hash(input.password);
  const created = await ctx.internalAdapter.createUser({
    email: input.email,
    name: input.username,
    username: input.username.toLowerCase(),
    displayUsername: input.username,
    role: input.isAdmin ? "admin" : "user",
    emailVerified: false,
  });
    await ctx.internalAdapter.linkAccount({
      userId: created.id,
      providerId: "credential",
      accountId: created.id,
      password: hash,
    });
    const user = getUserById(db, created.id) as User;
    indexText(db, { kind: "user", item_id: user.id, repo_id: null, title: user.username, body: "", updated_at: new Date().toISOString() });
    return user;
  }

/** Sets a password and signs the user out everywhere (a reset is only useful if the old sessions die). */
export async function setPassword(auth: Auth, user: User, password: string): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ServiceError("invalid", `password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  const ctx = await authContext(auth);
  const hash = await ctx.password.hash(password);
  const account = await ctx.internalAdapter.findCredentialAccount(user.id);
  if (account) await ctx.internalAdapter.updatePassword(user.id, hash);
  else await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
  await ctx.internalAdapter.deleteUserSessions(user.id);
}

export function setAdmin(db: Database, user: User, isAdmin: boolean): User {
  db.query("UPDATE user SET role = ?, updatedAt = ? WHERE id = ?").run(isAdmin ? "admin" : "user", new Date().toISOString(), user.id);
  return getUserById(db, user.id) as User;
}

export function setBanned(db: Database, user: User, banned: boolean, reason?: string): User {
  db.query("UPDATE user SET banned = ?, banReason = ?, updatedAt = ? WHERE id = ?").run(
    banned ? 1 : 0,
    banned ? (reason ?? "banned by an administrator") : null,
    new Date().toISOString(),
    user.id,
  );
  return getUserById(db, user.id) as User;
}

/** Deletes the user, their sessions and the repos they own (on disk too). Issues and comments stay, authored by a ghost. */
export async function deleteUser(auth: Auth, db: Database, dataDir: string, user: User): Promise<void> {
  const owned = db.query<{ id: number }, [string]>("SELECT id FROM repos WHERE owner_user_id = ?").all(user.id);
  const ctx = await authContext(auth);
  await ctx.internalAdapter.deleteUser(user.id);
  for (const repo of owned) {
    await rm(repoStoragePath(dataDir, repo.id), { recursive: true, force: true });
    db.query("DELETE FROM settings WHERE key = ?").run(`repo_storage:${repo.id}`);
  }
}

/** Checks a username/password pair against Better Auth's credential account; null when unknown or wrong. */
export async function verifyPassword(auth: Auth, db: Database, username: string, password: string): Promise<User | null> {
  const ctx = await authContext(auth);
  const user = getUserByUsername(db, username);
  if (!user) {
    // Spend the same time as a real check so a missing user is not faster than a wrong password.
    await ctx.password.hash(password);
    return null;
  }
  if (user.banned) return null;
  const account = await ctx.internalAdapter.findCredentialAccount(user.id);
  if (!account?.password) return null;
  const ok = await ctx.password.verify({ password, hash: account.password });
  return ok ? user : null;
}
