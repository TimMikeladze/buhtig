/**
 * Actions secrets and variables, at repo and org scope.
 *
 * Secrets are sealed with XChaCha20-Poly1305 (`crypto.ts`) under a key derived from
 * `BUHTIG_SECRET_KEY`, with the scope and name as associated data — so a ciphertext moved to
 * another repo's row will not open. The plaintext leaves the database only to be handed to a job
 * the server itself scheduled, and every value is registered with the log masker before that job's
 * first step runs.
 *
 * A repo secret shadows an org secret of the same name, which is GitHub's precedence.
 */
import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { deriveKey, open, seal } from "./crypto.ts";
import { ServiceError } from "./errors.ts";
import type { Repo } from "./repos.ts";

export type Scope = { type: "repo" | "org"; id: string };

export const repoScope = (repo: Pick<Repo, "id">): Scope => ({ type: "repo", id: String(repo.id) });
export const orgScope = (orgId: string): Scope => ({ type: "org", id: orgId });

export interface SecretInfo {
  name: string;
  created_at: string;
  updated_at: string;
}

export interface VariableInfo extends SecretInfo {
  value: string;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_SECRET_BYTES = 64 * 1024;

export function checkName(name: string): string {
  if (!NAME.test(name) || name.length > 100) {
    throw new ServiceError("invalid", "a name must be letters, digits and underscores, and may not start with a digit");
  }
  if (/^GITHUB_/i.test(name)) throw new ServiceError("invalid", "names starting with GITHUB_ are reserved");
  return name.toUpperCase();
}

const keys = new WeakMap<Database, { key: Uint8Array; configured?: string }>();
const developmentDatabases = new WeakSet<Database>();
let warned = false;

export function allowDevelopmentSecretKey(db: Database): void {
  developmentDatabases.add(db);
}

export function validateSecretKeyConfiguration(env: Record<string, string | undefined> = Bun.env): void {
  if (env.NODE_ENV === "production" && env.BUHTIG_DEV !== "1" && !env.BUHTIG_SECRET_KEY?.trim()) {
    throw new Error("BUHTIG_SECRET_KEY is required in production; store the encryption key outside the database");
  }
}

/**
 * The key everything is sealed under. `BUHTIG_SECRET_KEY` is the supported way; without it a random
 * key is generated once and kept in `settings`, which protects a stolen database file no better
 * than the file protects itself — hence the warning, once per process.
 */
export function secretKey(db: Database, env: Record<string, string | undefined> = Bun.env): Uint8Array {
  if (!developmentDatabases.has(db)) validateSecretKeyConfiguration(env);
  const configured = env.BUHTIG_SECRET_KEY?.trim();
  const cached = keys.get(db);
  if (cached && cached.configured === configured) return cached.key;
  let key: Uint8Array;
  if (configured) {
    key = deriveKey(configured);
  } else {
    const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("actions_secret_key");
    if (row) {
      key = deriveKey(row.value);
    } else {
      const generated = randomBytes(32).toString("hex");
      db.query("INSERT INTO settings (key, value) VALUES (?, ?)").run("actions_secret_key", generated);
      key = deriveKey(generated);
    }
    if (!warned) {
      warned = true;
      console.warn("buhtig: BUHTIG_SECRET_KEY is not set — Actions secrets are sealed with a key stored in the database itself.");
    }
  }
  keys.set(db, { key, configured });
  return key;
}

/** Scope and name are authenticated, so a row copied between scopes fails to open rather than decrypting. */
function aad(scope: Scope, name: string): Uint8Array {
  return new TextEncoder().encode(`${scope.type}:${scope.id}:${name}`);
}

export function setSecret(db: Database, scope: Scope, rawName: string, value: string): SecretInfo {
  const name = checkName(rawName);
  if (Buffer.byteLength(value) > MAX_SECRET_BYTES) throw new ServiceError("invalid", `a secret may be at most ${MAX_SECRET_BYTES} bytes`);
  const { nonce, box } = seal(secretKey(db), new TextEncoder().encode(value), aad(scope, name));
  db.query(
    `INSERT INTO actions_secrets (scope_type, scope_id, name, ciphertext, nonce) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (scope_type, scope_id, name) DO UPDATE SET ciphertext = excluded.ciphertext, nonce = excluded.nonce,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).run(scope.type, scope.id, name, Buffer.from(box).toString("base64"), Buffer.from(nonce).toString("base64"));
  return getSecretInfo(db, scope, name)!;
}

export function getSecretInfo(db: Database, scope: Scope, name: string): SecretInfo | null {
  return db
    .query<SecretInfo, [string, string, string]>("SELECT name, created_at, updated_at FROM actions_secrets WHERE scope_type = ? AND scope_id = ? AND name = ?")
    .get(scope.type, scope.id, name.toUpperCase());
}

/** Names only — a stored secret is never readable back through the API, as on GitHub. */
export function listSecrets(db: Database, scope: Scope): SecretInfo[] {
  return db
    .query<SecretInfo, [string, string]>("SELECT name, created_at, updated_at FROM actions_secrets WHERE scope_type = ? AND scope_id = ? ORDER BY name")
    .all(scope.type, scope.id);
}

export function deleteSecret(db: Database, scope: Scope, name: string): void {
  const res = db.query("DELETE FROM actions_secrets WHERE scope_type = ? AND scope_id = ? AND name = ?").run(scope.type, scope.id, name.toUpperCase());
  if (res.changes === 0) throw new ServiceError("not_found", "Secret not found");
}

interface SecretRow {
  name: string;
  ciphertext: string;
  nonce: string;
}

function decryptScope(db: Database, scope: Scope, into: Record<string, string>): void {
  const key = secretKey(db);
  const rows = db
    .query<SecretRow, [string, string]>("SELECT name, ciphertext, nonce FROM actions_secrets WHERE scope_type = ? AND scope_id = ?")
    .all(scope.type, scope.id);
  for (const row of rows) {
    const plain = open(key, new Uint8Array(Buffer.from(row.nonce, "base64")), new Uint8Array(Buffer.from(row.ciphertext, "base64")), aad(scope, row.name));
    // A value that will not open is a key change or a tampered row; skipping it is the only safe answer.
    if (plain) into[row.name] = new TextDecoder().decode(plain);
    else console.error(`actions secret ${scope.type}:${scope.id}:${row.name} could not be decrypted`);
  }
}

/** Every secret a job in this repo sees: the org's, then the repo's on top. */
export function secretsFor(db: Database, repo: Repo): Record<string, string> {
  const out: Record<string, string> = {};
  if (repo.owner_org_id) decryptScope(db, orgScope(repo.owner_org_id), out);
  decryptScope(db, repoScope(repo), out);
  return out;
}

export function setVariable(db: Database, scope: Scope, rawName: string, value: string): VariableInfo {
  const name = checkName(rawName);
  if (Buffer.byteLength(value) > MAX_SECRET_BYTES) throw new ServiceError("invalid", `a variable may be at most ${MAX_SECRET_BYTES} bytes`);
  db.query(
    `INSERT INTO actions_variables (scope_type, scope_id, name, value) VALUES (?, ?, ?, ?)
     ON CONFLICT (scope_type, scope_id, name) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).run(scope.type, scope.id, name, value);
  return getVariable(db, scope, name)!;
}

export function getVariable(db: Database, scope: Scope, name: string): VariableInfo | null {
  return db
    .query<VariableInfo, [string, string, string]>(
      "SELECT name, value, created_at, updated_at FROM actions_variables WHERE scope_type = ? AND scope_id = ? AND name = ?",
    )
    .get(scope.type, scope.id, name.toUpperCase());
}

export function listVariableInfos(db: Database, scope: Scope): VariableInfo[] {
  return db
    .query<VariableInfo, [string, string]>("SELECT name, value, created_at, updated_at FROM actions_variables WHERE scope_type = ? AND scope_id = ? ORDER BY name")
    .all(scope.type, scope.id);
}

export function deleteVariable(db: Database, scope: Scope, name: string): void {
  const res = db.query("DELETE FROM actions_variables WHERE scope_type = ? AND scope_id = ? AND name = ?").run(scope.type, scope.id, name.toUpperCase());
  if (res.changes === 0) throw new ServiceError("not_found", "Variable not found");
}

/** The `vars` context for a job in this repo: the org's variables with the repo's on top. */
export function listVariables(db: Database, repo: Repo): Record<string, string> {
  const out: Record<string, string> = {};
  const take = (scope: Scope) => {
    for (const row of listVariableInfos(db, scope)) out[row.name] = row.value;
  };
  if (repo.owner_org_id) take(orgScope(repo.owner_org_id));
  take(repoScope(repo));
  return out;
}
