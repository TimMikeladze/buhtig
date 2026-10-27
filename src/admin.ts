import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Database } from "bun:sqlite";
import { authConfigFromEnv, type Auth } from "./auth/better-auth.ts";
import { loadConfig } from "./config.ts";
import { openData } from "./db/index.ts";
import { ServiceError } from "./services/errors.ts";
import { ensureSearch, reindexAll } from "./services/search-index.ts";
import { createToken, parseDuration } from "./services/tokens.ts";
import { createUser, deleteUser, getUserByUsername, listUsers, setAdmin, setBanned, setPassword, type User } from "./services/users.ts";

export interface Output {
  /** Machine-readable result (the token itself goes here so `TOKEN=$(buhtig admin create-token ...)` works). */
  out(line: string): void;
  /** Human notes. */
  err(line: string): void;
}

const consoleOutput: Output = { out: (l) => console.log(l), err: (l) => console.error(l) };

const COMMON = { data: { type: "string" } } as const;

export const ADMIN_USAGE = `usage: buhtig admin <command>

  create-user <username> --email <e> --password <p> [--admin] [--data <dir>]
  create-token <username> [--name ci] [--expires 30d] [--data <dir>]
  set-password <username> --password <p> [--data <dir>]      (also signs them out everywhere)
  set-admin <username> [--off] [--data <dir>]
  set-banned <username> [--off] [--reason <why>] [--data <dir>]
  list-users [--data <dir>]
  delete-user <username> [--data <dir>]                      (also deletes the repos they own)
  backup <file.db> [--data <dir>]`;

/** `buhtig admin ...`: works directly on the data dir, no running server needed. */
export async function runAdmin(argv: string[], output: Output = consoleOutput): Promise<void> {
  const [sub, ...rest] = argv;
  switch (sub) {
    case "create-user":
      return createUserCommand(rest, output);
    case "create-token":
      return createTokenCommand(rest, output);
    case "set-password":
      return setPasswordCommand(rest, output);
    case "set-admin":
      return setAdminCommand(rest, output);
    case "set-banned":
      return setBannedCommand(rest, output);
    case "list-users":
      return listUsersCommand(rest, output);
    case "delete-user":
      return deleteUserCommand(rest, output);
    case "backup":
      return backupCommand(rest, output);
    default:
      throw new Error(`${ADMIN_USAGE}${sub ? `\n\n(unknown subcommand: ${sub})` : ""}`);
  }
}

interface Handle {
  db: Database;
  auth: Auth;
  dataDir: string;
  close(): void;
}

async function open(dataFlag: string | undefined): Promise<Handle> {
  const config = loadConfig({ data: dataFlag });
  mkdirSync(join(config.dataDir, "repos"), { recursive: true });
  const { db, auth } = await openData(join(config.dataDir, "buhtig.db"), authConfigFromEnv());
  // Writes here update the search index too, so it must exist; a new schema is rebuilt now, as `serve` would.
  if (ensureSearch(db)) await reindexAll(db, config.dataDir);
  return { db, auth, dataDir: config.dataDir, close: () => db.close() };
}

/** Every command but `create-user` and `backup` starts from an existing user. */
function must(db: Database, username: string): User {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `no such user: ${username}`);
  return user;
}

async function createUserCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { ...COMMON, email: { type: "string" }, password: { type: "string" }, admin: { type: "boolean" } },
  });
  const [username] = positionals;
  if (!username || positionals.length > 1 || !values.email || !values.password) {
    throw new Error("usage: buhtig admin create-user <username> --email <e> --password <p> [--admin] [--data <dir>]");
  }
  const h = await open(values.data);
  try {
    const user = await createUser(h.auth, h.db, {
      username,
      email: values.email,
      password: values.password,
      isAdmin: values.admin,
    });
    output.out(`created ${user.is_admin ? "admin " : ""}user ${user.username} (id ${user.id})`);
  } finally {
    h.close();
  }
}

async function createTokenCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { ...COMMON, name: { type: "string" }, expires: { type: "string" } },
  });
  const [username] = positionals;
  if (!username || positionals.length > 1) {
    throw new Error("usage: buhtig admin create-token <username> [--name ci] [--expires 30d] [--data <dir>]");
  }
  const h = await open(values.data);
  try {
    const user = must(h.db, username);
    const expiresAt = values.expires ? new Date(Date.now() + parseDuration(values.expires)).toISOString() : null;
    const { token, record } = createToken(h.db, user.id, { name: values.name ?? "cli", expiresAt });
    output.err(`created token "${record.name}" for ${user.username}${record.expires_at ? `, expires ${record.expires_at}` : ", no expiry"}`);
    output.err("this is the only time the token is shown:");
    output.out(token);
  } finally {
    h.close();
  }
}

async function setPasswordCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON, password: { type: "string" } } });
  const [username] = positionals;
  if (!username || positionals.length > 1 || !values.password) {
    throw new Error("usage: buhtig admin set-password <username> --password <p> [--data <dir>]");
  }
  const h = await open(values.data);
  try {
    const user = must(h.db, username);
    await setPassword(h.auth, user, values.password);
    output.out(`set a new password for ${user.username}; their sessions were signed out`);
  } finally {
    h.close();
  }
}

async function setAdminCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON, off: { type: "boolean" } } });
  const [username] = positionals;
  if (!username || positionals.length > 1) throw new Error("usage: buhtig admin set-admin <username> [--off] [--data <dir>]");
  const h = await open(values.data);
  try {
    const user = setAdmin(h.db, must(h.db, username), !values.off);
    output.out(`${user.username} is ${user.is_admin ? "now an admin" : "no longer an admin"}`);
  } finally {
    h.close();
  }
}

async function setBannedCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { ...COMMON, off: { type: "boolean" }, reason: { type: "string" } },
  });
  const [username] = positionals;
  if (!username || positionals.length > 1) throw new Error("usage: buhtig admin set-banned <username> [--off] [--reason <why>] [--data <dir>]");
  const h = await open(values.data);
  try {
    const user = setBanned(h.db, must(h.db, username), !values.off, values.reason);
    output.out(`${user.username} is ${user.banned ? "banned: they cannot sign in or use their tokens" : "no longer banned"}`);
  } finally {
    h.close();
  }
}

async function listUsersCommand(argv: string[], output: Output): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { ...COMMON } });
  const h = await open(values.data);
  try {
    for (const user of listUsers(h.db)) {
      const flags = [user.is_admin ? "admin" : "", user.banned ? "banned" : ""].filter(Boolean).join(",");
      output.out(`${user.username}\t${user.email}\t${flags || "-"}\t${user.created_at}`);
    }
  } finally {
    h.close();
  }
}

async function deleteUserCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON } });
  const [username] = positionals;
  if (!username || positionals.length > 1) throw new Error("usage: buhtig admin delete-user <username> [--data <dir>]");
  const h = await open(values.data);
  try {
    const user = must(h.db, username);
    await deleteUser(h.auth, h.db, h.dataDir, user);
    output.out(`deleted ${user.username} and the repos they owned; their issues and comments remain, authored by a ghost`);
  } finally {
    h.close();
  }
}

/** A consistent copy of the database with `VACUUM INTO`, safe to run while the server is up. The repos are plain git dirs; copy them too. */
async function backupCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON } });
  const [target] = positionals;
  if (!target || positionals.length > 1) throw new Error("usage: buhtig admin backup <file.db> [--data <dir>]");
  const config = loadConfig({ data: values.data });
  // Backing up must work before an upgrade or repair, without changing schema, journals or Git paths.
  const db = new Database(join(config.dataDir, "buhtig.db"), { readonly: true, strict: true });
  try {
    const path = target.startsWith("/") ? target : join(process.cwd(), target);
    db.run("PRAGMA busy_timeout = 5000");
    db.query("VACUUM INTO ?").run(path);
    output.out(path);
    output.err(`copied the database to ${path}; also back up ${join(config.dataDir, "repos")} and ${join(config.dataDir, "actions-blobs")}`);
  } finally {
    db.close();
  }
}
