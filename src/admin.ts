import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import { openDb } from "./db/index.ts";
import { ServiceError } from "./services/errors.ts";
import { createToken, parseDuration } from "./services/tokens.ts";
import { createUser, getUserByUsername } from "./services/users.ts";

export interface Output {
  /** Machine-readable result (the token itself goes here so `TOKEN=$(bunhub admin create-token ...)` works). */
  out(line: string): void;
  /** Human notes. */
  err(line: string): void;
}

const consoleOutput: Output = { out: (l) => console.log(l), err: (l) => console.error(l) };

const COMMON = { data: { type: "string" } } as const;

/** `bunhub admin <create-user|create-token> ...`: works directly on the data dir, no running server needed. */
export async function runAdmin(argv: string[], output: Output = consoleOutput): Promise<void> {
  const [sub, ...rest] = argv;
  switch (sub) {
    case "create-user":
      return createUserCommand(rest, output);
    case "create-token":
      return createTokenCommand(rest, output);
    default:
      throw new Error(`usage: bunhub admin <create-user|create-token> ...${sub ? ` (unknown subcommand: ${sub})` : ""}`);
  }
}

function openData(dataFlag: string | undefined) {
  const config = loadConfig({ data: dataFlag });
  mkdirSync(join(config.dataDir, "repos"), { recursive: true });
  return openDb(join(config.dataDir, "bunhub.db"));
}

async function createUserCommand(argv: string[], output: Output): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { ...COMMON, email: { type: "string" }, password: { type: "string" }, admin: { type: "boolean" } },
  });
  const [username] = positionals;
  if (!username || positionals.length > 1 || !values.email || !values.password) {
    throw new Error("usage: bunhub admin create-user <username> --email <e> --password <p> [--admin] [--data <dir>]");
  }
  const db = openData(values.data);
  try {
    const user = await createUser(db, { username, email: values.email, password: values.password, isAdmin: values.admin });
    output.out(`created ${user.is_admin ? "admin " : ""}user ${user.username} (id ${user.id})`);
  } finally {
    db.close();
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
    throw new Error("usage: bunhub admin create-token <username> [--name ci] [--expires 30d] [--data <dir>]");
  }
  const db = openData(values.data);
  try {
    const user = getUserByUsername(db, username);
    if (!user) throw new ServiceError("not_found", `no such user: ${username}`);
    const expiresAt = values.expires ? new Date(Date.now() + parseDuration(values.expires)).toISOString() : null;
    const { token, record } = createToken(db, user.id, { name: values.name ?? "cli", expiresAt });
    output.err(`created token "${record.name}" for ${user.username}${record.expires_at ? `, expires ${record.expires_at}` : ", no expiry"}`);
    output.err("this is the only time the token is shown:");
    output.out(token);
  } finally {
    db.close();
  }
}
