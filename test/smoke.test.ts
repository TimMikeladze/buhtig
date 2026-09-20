import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { runMigrations } from "../src/db/index.ts";
import { isValidOwner, isValidRepoName, repoPath } from "../src/git/exec.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

describe("server", () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startTestServer();
  });
  afterAll(() => srv.cleanup());

  test("health endpoint returns 200", async () => {
    for (const path of ["/healthz", "/api/v1/healthz"]) {
      const res = await srv.fetch(path);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "ok", version: expect.any(String) });
    }
  });

  test("unknown route is a JSON 404", async () => {
    const res = await srv.fetch("/api/v1/nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("not_found");
  });

  test("creates the data dir with a WAL database", () => {
    expect(existsSync(join(srv.dataDir, "buhtig.db"))).toBe(true);
    const mode = srv.ctx.db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get();
    expect(mode?.journal_mode).toBe("wal");
    const fk = srv.ctx.db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get();
    expect(fk?.foreign_keys).toBe(1);
  });

  test("git runs in the isolated env", async () => {
    const r = await runGit(["config", "--list", "--show-origin"]);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("credential.helper=osxkeychain");
  });
});

describe("migrations", () => {
  test("apply in order once and are recorded", () => {
    const db = new Database(":memory:");
    const list = [
      { id: 2, name: "b", sql: "CREATE TABLE b (id INTEGER)" },
      { id: 1, name: "a", sql: "CREATE TABLE a (id INTEGER)" },
    ];
    expect(runMigrations(db, list)).toEqual([1, 2]);
    expect(runMigrations(db, list)).toEqual([]);
    expect(db.query("SELECT id FROM migrations ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

describe("config", () => {
  test("port precedence: flag, env, default", () => {
    expect(loadConfig({ port: "8000" }, { PORT: "9000" })).toMatchObject({ port: 8000, portExplicit: true });
    expect(loadConfig({}, { PORT: "9000" })).toMatchObject({ port: 9000, portExplicit: true });
    expect(loadConfig({}, {})).toMatchObject({ port: 7070, portExplicit: false });
    expect(() => loadConfig({ port: "abc" }, {})).toThrow();
  });
});

describe("name validation", () => {
  test("rejects path tricks", () => {
    expect(isValidOwner("alice")).toBe(true);
    expect(isValidOwner("../etc")).toBe(false);
    expect(isValidOwner("a/b")).toBe(false);
    expect(isValidRepoName("my.repo_1")).toBe(true);
    for (const bad of ["..", ".hidden", "a/b", "x.git", "a..b", "", "a b"]) expect(isValidRepoName(bad)).toBe(false);
    expect(() => repoPath("/d", "alice", "../x")).toThrow();
    expect(repoPath("/d", "alice", "app")).toBe("/d/repos/alice/app.git");
  });
});
