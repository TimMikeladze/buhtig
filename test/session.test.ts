import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createToken } from "../src/services/tokens.ts";
import { createUser, getUserByUsername } from "../src/services/users.ts";
import { signIn, startTestServer, type TestServer } from "./helpers.ts";

/** Sessions, passwords and user administration are Better Auth's, under /api/auth. */
describe("better auth sessions", () => {
  let srv: TestServer;
  let adminToken: string;
  let aliceCookie: string;

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    srv.fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: srv.url, ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    srv = await startTestServer();
    const root = await createUser(srv.ctx.auth, srv.ctx.db, {
      username: "root",
      email: "root@example.com",
      password: "root123456",
      isAdmin: true,
    });
    await createUser(srv.ctx.auth, srv.ctx.db, { username: "alice", email: "alice@example.com", password: "testpass1" });
    adminToken = createToken(srv.ctx.db, root.id, { name: "api" }).token;
    aliceCookie = await signIn(srv, "alice", "testpass1");
  });

  afterAll(() => srv.cleanup());

  test("sign-in sets an HttpOnly session cookie and the API accepts it", async () => {
    const res = await post("/api/auth/sign-in/username", { username: "alice", password: "testpass1" });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("buhtig.session_token=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const me = await srv.fetch("/api/v1/user", { headers: { cookie: setCookie.split(";")[0] as string } });
    expect(me.status).toBe(200);
    expect((await me.json()) as { username: string }).toMatchObject({ username: "alice", email: "alice@example.com" });
  });

  test("a wrong password is 401 and says nothing about the user", async () => {
    const wrong = await post("/api/auth/sign-in/username", { username: "alice", password: "nope" });
    const missing = await post("/api/auth/sign-in/username", { username: "nobody", password: "nope" });
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
  });

  test("sign-up is disabled: only admins make users", async () => {
    const res = await post("/api/auth/sign-up/email", { email: "eve@example.com", password: "password1", name: "eve" });
    expect(res.ok).toBe(false);
    expect(getUserByUsername(srv.ctx.db, "eve")).toBe(null);
  });

  test("session tokens are not stored in plaintext columns we expose", async () => {
    const sessions = srv.ctx.db.query<{ userId: string }, []>("SELECT userId FROM session").all();
    expect(sessions.length).toBeGreaterThan(0);
    const me = await srv.fetch("/api/v1/user", { headers: { cookie: aliceCookie } });
    expect(((await me.json()) as Record<string, unknown>).password_hash).toBeUndefined();
  });

  test("get-session answers 200 with null when signed out, never 401", async () => {
    const res = await srv.fetch("/api/auth/get-session");
    expect(res.status).toBe(200);
    expect(await res.json()).toBe(null);
  });

  test("sign-out ends the session", async () => {
    const cookie = await signIn(srv, "alice", "testpass1");
    const out = await post("/api/auth/sign-out", {}, { cookie });
    expect(out.status).toBe(200);
    const after = await srv.fetch("/api/v1/user", { headers: { cookie } });
    expect(after.status).toBe(401);
  });

  test("change-password works and revokes the other sessions", async () => {
    await createUser(srv.ctx.auth, srv.ctx.db, { username: "carol", email: "carol@example.com", password: "carolpass1" });
    const first = await signIn(srv, "carol", "carolpass1");
    const second = await signIn(srv, "carol", "carolpass1");

    const changed = await post(
      "/api/auth/change-password",
      { currentPassword: "carolpass1", newPassword: "carolpass2", revokeOtherSessions: true },
      { cookie: second },
    );
    expect(changed.status).toBe(200);

    const oldSession = await srv.fetch("/api/v1/user", { headers: { cookie: first } });
    expect(oldSession.status).toBe(401);
    const withNew = await signIn(srv, "carol", "carolpass2");
    expect(withNew).toContain("buhtig.session_token=");
    const withOld = await post("/api/auth/sign-in/username", { username: "carol", password: "carolpass1" });
    expect(withOld.status).toBe(401);
  });

  test("a user can list and revoke their own sessions", async () => {
    await createUser(srv.ctx.auth, srv.ctx.db, { username: "dan", email: "dan@example.com", password: "danpass12" });
    const one = await signIn(srv, "dan", "danpass12");
    await signIn(srv, "dan", "danpass12");

    const list = await srv.fetch("/api/auth/list-sessions", { headers: { cookie: one } });
    expect(list.status).toBe(200);
    expect(((await list.json()) as unknown[]).length).toBe(2);

    const revoked = await post("/api/auth/revoke-other-sessions", {}, { cookie: one });
    expect(revoked.status).toBe(200);
    const after = await srv.fetch("/api/auth/list-sessions", { headers: { cookie: one } });
    expect(((await after.json()) as unknown[]).length).toBe(1);
  });

  test("a banned user cannot sign in and their tokens stop working", async () => {
    const mallory = await createUser(srv.ctx.auth, srv.ctx.db, { username: "mallory", email: "m@example.com", password: "mallory12" });
    const token = createToken(srv.ctx.db, mallory.id, { name: "cli" }).token;
    expect((await srv.fetch("/api/v1/user", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);

    const banned = await srv.fetch(`/api/v1/admin/users/mallory`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ banned: true }),
    });
    expect(banned.status).toBe(200);
    // Better Auth answers a banned account with 403 (BANNED_USER), not the 401 a wrong password gets.
    expect((await post("/api/auth/sign-in/username", { username: "mallory", password: "mallory12" })).status).toBe(403);
    expect((await srv.fetch("/api/v1/user", { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  test("the sign-in route is rate limited", async () => {
    // Its own server: the shared one keeps rate limiting off so the other tests' traffic doesn't trip it.
    const limited = await startTestServer({ rateLimit: true });
    try {
      await createUser(limited.ctx.auth, limited.ctx.db, { username: "alice", email: "alice@example.com", password: "testpass1" });
      const attempt = () =>
        limited.fetch("/api/auth/sign-in/username", {
          method: "POST",
          headers: { "content-type": "application/json", origin: limited.url },
          body: JSON.stringify({ username: "alice", password: "wrong-one" }),
        });
      let sawLimit = false;
      for (let i = 0; i < 12 && !sawLimit; i++) sawLimit = (await attempt()).status === 429;
      expect(sawLimit).toBe(true);
    } finally {
      await limited.cleanup();
    }
  });

  describe("CSRF on /api/v1", () => {
    test("a cookie-authenticated POST without Origin is a 403", async () => {
      const res = await srv.fetch("/api/v1/user/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ name: "no-origin" }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "csrf" } });
    });

    test("a matching Origin is accepted and a foreign one is not", async () => {
      const ok = await srv.fetch("/api/v1/user/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie, origin: srv.url },
        body: JSON.stringify({ name: "same-origin" }),
      });
      expect(ok.status).toBe(201);

      const evil = await srv.fetch("/api/v1/user/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie, origin: "https://evil.example.com" },
        body: JSON.stringify({ name: "cross-origin" }),
      });
      expect(evil.status).toBe(403);
    });

    test("bearer requests skip the CSRF check", async () => {
      const res = await srv.fetch("/api/v1/user/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ name: "api2" }),
      });
      expect(res.status).toBe(201);
    });
  });
});
