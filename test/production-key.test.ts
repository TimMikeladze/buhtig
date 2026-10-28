import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fileURLToPath } from "node:url";
import { secretKey } from "../src/services/secrets.ts";

function database(): Database {
  const db = new Database(":memory:");
  db.run("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return db;
}

test("production refuses a database-stored encryption key", () => {
  const db = database();
  try {
    expect(() => secretKey(db, { NODE_ENV: "production" })).toThrow(/BUHTIG_SECRET_KEY.*required/);
    expect(db.query("SELECT 1 FROM settings WHERE key = 'actions_secret_key'").get()).toBeNull();
  } finally { db.close(); }
});

test("a cached development key cannot bypass production configuration", () => {
  const db = database();
  try {
    secretKey(db, { NODE_ENV: "development" });
    expect(() => secretKey(db, { NODE_ENV: "production" })).toThrow(/BUHTIG_SECRET_KEY.*required/);
  } finally { db.close(); }
});

test("production uses the configured external key without persisting it", () => {
  const db = database();
  try {
    const key = secretKey(db, { NODE_ENV: "production", BUHTIG_SECRET_KEY: "ab".repeat(32) });
    expect(Buffer.from(key).toString("hex")).toBe("ab".repeat(32));
    expect(db.query("SELECT 1 FROM settings").get()).toBeNull();
  } finally { db.close(); }
});

test("an external key replaces a previously cached development key", () => {
  const db = database();
  try {
    secretKey(db, { NODE_ENV: "development" });
    const external = secretKey(db, { NODE_ENV: "production", BUHTIG_SECRET_KEY: "ab".repeat(32) });
    expect(Buffer.from(external).toString("hex")).toBe("ab".repeat(32));
  } finally { db.close(); }
});

test("development retains its stable local encryption key", () => {
  const db = database();
  try {
    const first = secretKey(db, { NODE_ENV: "development" });
    const stored = db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'actions_secret_key'").get();
    expect(stored?.value).toHaveLength(64);
    expect(secretKey(db, { NODE_ENV: "development" })).toEqual(first);
  } finally { db.close(); }
});

test("production fails before accepting work when encryption is enabled without an external key", async () => {
  const serverModule = fileURLToPath(new URL("../src/server.ts", import.meta.url));
  const child = Bun.spawn([process.execPath, "--eval", `
    import { startServer } from ${JSON.stringify(serverModule)};
    import { mkdtemp, rm } from "node:fs/promises";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    const dataDir = await mkdtemp(join(tmpdir(), "buhtig-production-key-"));
    let server;
    try { server = await startServer({ port: 0, dataDir }); }
    finally { if (server) await server.stop(); await rm(dataDir, { recursive: true, force: true }); }
  `], {
    env: { PATH: Bun.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "production", BUHTIG_LOG: "none" },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  expect(code).not.toBe(0);
  expect(stdout + stderr).toMatch(/BUHTIG_SECRET_KEY.*required/);
});

test("explicit development and demo modes retain local key generation", async () => {
  const serverModule = fileURLToPath(new URL("../src/server.ts", import.meta.url));
  const secretsModule = fileURLToPath(new URL("../src/services/secrets.ts", import.meta.url));
  const child = Bun.spawn([process.execPath, "--eval", `
    import { startServer } from ${JSON.stringify(serverModule)};
    import { secretKey } from ${JSON.stringify(secretsModule)};
    import { mkdtemp, rm } from "node:fs/promises";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    for (const mode of ["dev", "demo"]) {
      const dataDir = await mkdtemp(join(tmpdir(), "buhtig-local-key-"));
      let server;
      try {
        server = await startServer({ port: 0, host: "127.0.0.1", dataDir, [mode]: true });
        if (secretKey(server.ctx.db).length !== 32) throw new Error("Local encryption key was not generated");
      }
      finally { if (server) await server.stop(); await rm(dataDir, { recursive: true, force: true }); }
    }
  `], {
    env: { PATH: Bun.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "production", BUHTIG_LOG: "none" },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  expect({ code, failure: code ? stdout + stderr : "" }).toEqual({ code: 0, failure: "" });
});
