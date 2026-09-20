import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { handleError } from "../src/api/errors.ts";
import { authenticate, requireAuth } from "../src/auth/middleware.ts";
import type { AppEnv } from "../src/server.ts";
import { hashToken, safeEqual } from "../src/auth/compare.ts";
import { createToken, parseDuration } from "../src/services/tokens.ts";
import { getUserByUsername } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const CLI = new URL("../src/cli.ts", import.meta.url).pathname;

async function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, CLI, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  return { code, stdout, stderr };
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const basic = (u: string, p: string) => ({ authorization: `Basic ${btoa(`${u}:${p}`)}` });
const json = (headers: Record<string, string>, body: unknown, method = "POST") => ({
  method,
  headers: { ...headers, "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("users and tokens", () => {
  let srv: TestServer;
  let adminToken: string;
  beforeAll(async () => {
    srv = await startTestServer();
    const u = await cli(["admin", "create-user", "root", "--email", "root@example.com", "--password", "hunter2hunter2", "--admin", "--data", srv.dataDir]);
    expect(u.code).toBe(0);
    const t = await cli(["admin", "create-token", "root", "--name", "boot", "--data", srv.dataDir]);
    expect(t.code).toBe(0);
    adminToken = t.stdout.trim();
  });
  afterAll(() => srv.cleanup());

  test("CLI-created admin token authenticates GET /user", async () => {
    expect(adminToken).toStartWith("bh_");
    const res = await srv.fetch("/api/v1/user", { headers: bearer(adminToken) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ username: "root", email: "root@example.com", is_admin: true });
    expect(JSON.stringify(body)).not.toContain("password");
  });

  test("GET /users/:name shows a public profile without email or admin flag", async () => {
    const res = await srv.fetch("/api/v1/users/root");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ username: "root" });
    expect(Object.keys(body).sort()).toEqual(["created_at", "id", "username"]);
    expect((await srv.fetch("/api/v1/users/nobody")).status).toBe(404);
  });

  test("missing, wrong, expired and revoked tokens get 401 in the error shape", async () => {
    const anon = await srv.fetch("/api/v1/user");
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).toContain("Bearer");
    expect(await anon.json()).toEqual({ error: { code: "unauthorized", message: "Authentication required" } });

    expect((await srv.fetch("/api/v1/user", { headers: bearer("bh_" + "0".repeat(48)) })).status).toBe(401);
    expect((await srv.fetch("/api/v1/user", { headers: bearer(adminToken.slice(0, -1) + "x") })).status).toBe(401);

    const root = getUserByUsername(srv.ctx.db, "root")!;
    const expired = createToken(srv.ctx.db, root.id, { name: "soon", expiresAt: new Date(Date.now() + 1000).toISOString() });
    expect((await srv.fetch("/api/v1/user", { headers: bearer(expired.token) })).status).toBe(200);
    srv.ctx.db.query("UPDATE tokens SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), expired.record.id);
    expect((await srv.fetch("/api/v1/user", { headers: bearer(expired.token) })).status).toBe(401);

    const doomed = createToken(srv.ctx.db, root.id, { name: "doomed" });
    const del = await srv.fetch(`/api/v1/user/tokens/${doomed.record.id}`, { method: "DELETE", headers: bearer(adminToken) });
    expect(del.status).toBe(204);
    expect((await srv.fetch("/api/v1/user", { headers: bearer(doomed.token) })).status).toBe(401);
  });

  test("the tokens table holds no plaintext tokens", () => {
    const rows = srv.ctx.db.query<{ token_hash: string }, []>("SELECT token_hash FROM tokens").all();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.token_hash)).toContain(hashToken(adminToken));
    for (const r of rows) expect(r.token_hash).toMatch(/^[0-9a-f]{64}$/);
    const dump = JSON.stringify(srv.ctx.db.query("SELECT * FROM tokens").all());
    expect(dump).not.toContain(adminToken);
    // Passwords live in Better Auth's credential accounts, hashed (scrypt), never beside the user row.
    const account = srv.ctx.db.query<{ password: string }, []>("SELECT password FROM account WHERE providerId = 'credential'").get()!;
    expect(account.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect(JSON.stringify(srv.ctx.db.query("SELECT * FROM user").all())).not.toContain("password");
  });

  test("token lifecycle over the API; plaintext shown once", async () => {
    const created = await srv.fetch("/api/v1/user/tokens", json(bearer(adminToken), { name: "ci", expires_at: new Date(Date.now() + 86_400_000).toISOString() }));
    expect(created.status).toBe(201);
    const made = (await created.json()) as { id: number; token: string; name: string; expires_at: string };
    expect(made.token).toStartWith("bh_");
    expect((await srv.fetch("/api/v1/user", { headers: bearer(made.token) })).status).toBe(200);

    const list = (await (await srv.fetch("/api/v1/user/tokens", { headers: bearer(adminToken) })).json()) as Array<Record<string, unknown>>;
    const mine = list.find((t) => t.id === made.id)!;
    expect(mine.name).toBe("ci");
    expect(mine.last_used_at).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain(made.token);
    expect("token" in mine || "token_hash" in mine).toBe(false);

    expect((await srv.fetch(`/api/v1/user/tokens/${made.id}`, { method: "DELETE", headers: bearer(adminToken) })).status).toBe(204);
    const after = (await (await srv.fetch("/api/v1/user/tokens", { headers: bearer(adminToken) })).json()) as Array<{ id: number; revoked_at: string | null }>;
    expect(after.find((t) => t.id === made.id)?.revoked_at).not.toBeNull();
    expect((await srv.fetch("/api/v1/user/tokens/99999", { method: "DELETE", headers: bearer(adminToken) })).status).toBe(404);
  });

  test("token creation validates input with zod", async () => {
    const bad = await srv.fetch("/api/v1/user/tokens", json(bearer(adminToken), { name: "" }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("validation_failed");
    const past = await srv.fetch("/api/v1/user/tokens", json(bearer(adminToken), { name: "x", expires_at: "2020-01-01T00:00:00Z" }));
    expect(past.status).toBe(400);
    const notJson = await srv.fetch("/api/v1/user/tokens", { method: "POST", headers: { ...bearer(adminToken), "content-type": "application/json" }, body: "{" });
    expect(notJson.status).toBe(400);
  });

  test("admins create users; non-admins cannot; duplicates conflict", async () => {
    const res = await srv.fetch("/api/v1/admin/users", json(bearer(adminToken), { username: "alice", email: "alice@example.com", password: "correct horse" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ username: "alice", is_admin: false });

    const dup = await srv.fetch("/api/v1/admin/users", json(bearer(adminToken), { username: "ALICE", email: "other@example.com", password: "correct horse" }));
    expect(dup.status).toBe(409);
    const weak = await srv.fetch("/api/v1/admin/users", json(bearer(adminToken), { username: "bob", email: "bob@example.com", password: "short" }));
    expect(weak.status).toBe(400);
    const badName = await srv.fetch("/api/v1/admin/users", json(bearer(adminToken), { username: "../x", email: "x@example.com", password: "correct horse" }));
    expect(badName.status).toBe(400);

    const alice = getUserByUsername(srv.ctx.db, "alice")!;
    const t = createToken(srv.ctx.db, alice.id, { name: "a" });
    const denied = await srv.fetch("/api/v1/admin/users", json(bearer(t.token), { username: "eve", email: "eve@example.com", password: "correct horse" }));
    expect(denied.status).toBe(403);
    const anon = await srv.fetch("/api/v1/admin/users", json({}, { username: "eve", email: "eve@example.com", password: "correct horse" }));
    expect(anon.status).toBe(401);
  });

  test("basic auth: token as password works; the API rejects passwords", async () => {
    const res = await srv.fetch("/api/v1/user", { headers: basic("root", adminToken) });
    expect(res.status).toBe(200);
    expect((await srv.fetch("/api/v1/user", { headers: basic("alice", adminToken) })).status).toBe(401);
    expect((await srv.fetch("/api/v1/user", { headers: basic("root", "hunter2hunter2") })).status).toBe(401);
    expect((await srv.fetch("/api/v1/user", { headers: { authorization: "Basic !!!" } })).status).toBe(401);
  });

  test("CLI errors and durations", async () => {
    const noUser = await cli(["admin", "create-token", "ghost", "--data", srv.dataDir]);
    expect(noUser.code).toBe(1);
    expect(noUser.stderr).toContain("no such user");
    expect(noUser.stdout).toBe("");
    const dup = await cli(["admin", "create-user", "root", "--email", "r2@example.com", "--password", "hunter2hunter2", "--data", srv.dataDir]);
    expect(dup.code).toBe(1);
    const exp = await cli(["admin", "create-token", "root", "--expires", "30d", "--name", "thirty", "--data", srv.dataDir]);
    expect(exp.code).toBe(0);
    expect(exp.stderr).toContain("expires");
    expect(exp.stderr).not.toContain(exp.stdout.trim());
    expect(parseDuration("30d")).toBe(30 * 86_400_000);
    expect(() => parseDuration("soon")).toThrow();
    expect(() => parseDuration("0d")).toThrow();
  });
});

describe("git-style basic auth", () => {
  test("allowPassword accepts the account password, otherwise 401", async () => {
    const srv = await startTestServer();
    try {
      await cli(["admin", "create-user", "gitter", "--email", "g@example.com", "--password", "s3cret-pass", "--data", srv.dataDir]);
      const app = new Hono<AppEnv>();
      app.use("*", async (c, next) => (c.set("ctx", srv.ctx), next()));
      app.use("*", authenticate({ allowPassword: true, challenge: 'Basic realm="buhtig"' }));
      app.get("/", (c) => c.json({ user: requireAuth(c).user.username }));
      app.onError(handleError);
      const ok = await app.request("/", { headers: basic("gitter", "s3cret-pass") });
      expect(await ok.json()).toEqual({ user: "gitter" });
      const bad = await app.request("/", { headers: basic("gitter", "wrong-pass") });
      expect(bad.status).toBe(401);
      expect(bad.headers.get("www-authenticate")).toBe('Basic realm="buhtig"');
      expect((await app.request("/", { headers: basic("nobody", "s3cret-pass") })).status).toBe(401);
    } finally {
      await srv.cleanup();
    }
  });
});

describe("safeEqual", () => {
  test("compares strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
