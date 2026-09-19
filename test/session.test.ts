import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createToken } from "../src/services/tokens.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const json = (body: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("session auth", () => {
  let srv: TestServer;
  let adminToken: string;

  beforeAll(async () => {
    srv = await startTestServer();
    const CLI = new URL("../src/cli.ts", import.meta.url).pathname;
    const adminUserRes = await Bun.spawn([process.execPath, CLI, "admin", "create-user", "root", "--email", "root@example.com", "--password", "root123456", "--admin", "--data", srv.dataDir], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    }).exited;
    expect(adminUserRes).toBe(0);

    const userRes = await Bun.spawn([process.execPath, CLI, "admin", "create-user", "alice", "--email", "alice@example.com", "--password", "testpass1", "--data", srv.dataDir], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    }).exited;
    expect(userRes).toBe(0);

    const tokenRes = await Bun.spawn([process.execPath, CLI, "admin", "create-token", "root", "--name", "api", "--data", srv.dataDir], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const tokenText = await tokenRes.stdout.text();
    adminToken = tokenText.trim();
  });

  afterAll(() => srv.cleanup());

  test("POST /session creates a session with login credentials", async () => {
    const res = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie");
    expect(setCookie?.includes("buhtig_session=")).toBe(true);
    expect(setCookie?.includes("HttpOnly")).toBe(true);
    expect(setCookie?.includes("SameSite=Lax")).toBe(true);
    expect(setCookie?.includes("Max-Age=2592000")).toBe(true);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.username).toBe("alice");
    expect(body.email).toBe("alice@example.com");
  });

  function getToken(cookies: string[]): string {
    const sessionCookie = cookies.find((c) => c.startsWith("buhtig_session="));
    const cookiePart = sessionCookie?.split(";")[0] ?? "";
    return cookiePart.split("=")[1] ?? "";
  }

  test("Session cookie authenticates requests", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    expect(login.status).toBe(200);
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const user = await srv.fetch("/api/v1/session", {
      headers: { cookie: `buhtig_session=${token}` },
    });
    expect(user.status).toBe(200);
    const userData = (await user.json()) as Record<string, unknown>;
    expect(userData.username).toBe("alice");
  });

  test("Session tokens are stored as SHA-256 hashes only", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const allSessions = srv.ctx.db.query<{ token_hash: string }, []>("SELECT token_hash FROM sessions").all();
    expect(allSessions.length).toBeGreaterThan(0);
    for (const session of allSessions) {
      expect(session.token_hash).toMatch(/^[0-9a-f]{64}$/);
    }
    const dump = JSON.stringify(srv.ctx.db.query("SELECT * FROM sessions").all());
    expect(dump).not.toContain(token);
  });

  test("DELETE /session deletes the session", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const logout = await srv.fetch("/api/v1/session", {
      method: "DELETE",
      headers: { cookie: `buhtig_session=${token}`, origin: srv.url },
    });
    expect(logout.status).toBe(204);

    const check = await srv.fetch("/api/v1/session", {
      headers: { cookie: `buhtig_session=${token}` },
    });
    expect(check.status).toBe(200);
    const body = await check.json();
    expect(body).toBe(null);
  });

  test("CSRF check rejects cookie-authenticated POST without Origin", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const res = await srv.fetch("/api/v1/user/tokens", {
      ...json({ name: "test", expires_at: null }, "POST"),
      headers: {
        "content-type": "application/json",
        cookie: `buhtig_session=${token}`,
      },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: { code: "csrf" } });
  });

  test("CSRF check accepts cookie-authenticated POST with matching Origin", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const res = await srv.fetch("/api/v1/user/tokens", {
      ...json({ name: "test", expires_at: null }, "POST"),
      headers: {
        "content-type": "application/json",
        cookie: `buhtig_session=${token}`,
        origin: srv.url,
      },
    });
    expect(res.status).toBe(201);
  });

  test("CSRF check rejects POST with foreign Origin", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const res = await srv.fetch("/api/v1/user/tokens", {
      ...json({ name: "test2", expires_at: null }, "POST"),
      headers: {
        "content-type": "application/json",
        cookie: `buhtig_session=${token}`,
        origin: "https://evil.example.com",
      },
    });
    expect(res.status).toBe(403);
  });

  test("Bearer token requests skip CSRF check", async () => {
    const res = await srv.fetch("/api/v1/user/tokens", {
      ...json({ name: "api2", expires_at: null }, "POST"),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
    });
    expect(res.status).toBe(201);
  });

  test("Login throttle: 10 failures return 429", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await srv.fetch("/api/v1/session", json({ username: "alice", password: "wrong" }));
      expect(res.status).toBe(401);
    }

    const res = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  test("Reserved names rejected for user creation", async () => {
    const res = await srv.fetch("/api/v1/admin/users", {
      ...json({ username: "api", email: "api@example.com", password: "test123456", is_admin: false }, "POST"),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
    });
    expect(res.status).toBe(409);
  });

  test("GET /admin/users is admin-only", async () => {
    const userRes = await srv.fetch("/api/v1/admin/users", {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(userRes.status).toBe(200);
    const users = (await userRes.json()) as Array<Record<string, unknown>>;
    expect(users.length).toBeGreaterThan(0);
    expect(users[0]?.username).toBe("alice");

    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const noAdminRes = await srv.fetch("/api/v1/admin/users", {
      headers: { cookie: `buhtig_session=${token}` },
    });
    expect(noAdminRes.status).toBe(403);
  });

  test("Login throttle keys on socket address, not X-Forwarded-For", async () => {
    const CLI = new URL("../src/cli.ts", import.meta.url).pathname;
    await Bun.spawn([process.execPath, CLI, "admin", "create-user", "bob", "--email", "bob@example.com", "--password", "bobpass1", "--data", srv.dataDir], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    }).exited;

    for (let i = 0; i < 11; i++) {
      const res = await srv.fetch("/api/v1/session", {
        ...json({ username: "bob", password: "wrong" }),
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `192.168.1.${i}`,
        },
      });
      if (i < 10) {
        expect(res.status).toBe(401);
      } else {
        expect(res.status).toBe(429);
      }
    }
  });

  test("Expired sessions are rejected", async () => {
    const login = await srv.fetch("/api/v1/session", json({ username: "alice", password: "testpass1" }));
    const cookies = login.headers.getSetCookie();
    const token = getToken(cookies);

    const expiresAtOneMinuteAgo = new Date(Date.now() - 60 * 1000).toISOString();
    srv.ctx.db.query("UPDATE sessions SET expires_at = ? WHERE token_hash IN (SELECT token_hash FROM sessions LIMIT 1)").run(expiresAtOneMinuteAgo);

    const res = await srv.fetch("/api/v1/session", {
      headers: { cookie: `buhtig_session=${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toBe(null);
  });

  test("POST /session rejects cross-origin requests with 403", async () => {
    const res = await srv.fetch("/api/v1/session", {
      ...json({ username: "alice", password: "testpass1" }),
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example.com",
      },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: { code: "csrf" } });
  });

  test("POST /session accepts same-origin Origin header", async () => {
    const CLI = new URL("../src/cli.ts", import.meta.url).pathname;
    await Bun.spawn([process.execPath, CLI, "admin", "create-user", "charlie", "--email", "charlie@example.com", "--password", "charliepass1", "--data", srv.dataDir], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    }).exited;

    const res = await srv.fetch("/api/v1/session", {
      ...json({ username: "charlie", password: "charliepass1" }),
      headers: {
        "content-type": "application/json",
        origin: srv.url,
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.username).toBe("charlie");
  });

  test("POST /session accepts missing Origin header", async () => {
    const CLI = new URL("../src/cli.ts", import.meta.url).pathname;
    await Bun.spawn([process.execPath, CLI, "admin", "create-user", "david", "--email", "david@example.com", "--password", "davidpass1", "--data", srv.dataDir], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    }).exited;

    const res = await srv.fetch("/api/v1/session", {
      ...json({ username: "david", password: "davidpass1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.username).toBe("david");
  });
});
