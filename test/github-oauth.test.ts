import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { GithubAuthConfig } from "../src/auth/github.ts";
import { githubConfigFromEnv, loginAllowed, isAdminLogin, signupAllowed, usernameForLogin } from "../src/auth/github.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const CONFIG: GithubAuthConfig = {
  clientId: "Iv1.test",
  clientSecret: "secret",
  signup: "off",
  allowedLogins: [],
  adminLogins: [],
};

describe("github provider config", () => {
  test("unset means off, half-set is an error", () => {
    expect(githubConfigFromEnv({})).toBeNull();
    expect(() => githubConfigFromEnv({ BUHTIG_GITHUB_CLIENT_ID: "id" })).toThrow(/both/);
    expect(() => githubConfigFromEnv({ BUHTIG_GITHUB_CLIENT_SECRET: "s" })).toThrow(/both/);
  });

  test("policy, allowlist and admin logins are read and normalised", () => {
    const cfg = githubConfigFromEnv({
      BUHTIG_GITHUB_CLIENT_ID: "id",
      BUHTIG_GITHUB_CLIENT_SECRET: "secret",
      BUHTIG_GITHUB_SIGNUP: "Open",
      BUHTIG_GITHUB_LOGINS: " Octocat , hubot ",
      BUHTIG_GITHUB_ADMIN_LOGINS: "Octocat",
    });
    expect(cfg).toMatchObject({ signup: "open", allowedLogins: ["octocat", "hubot"], adminLogins: ["octocat"] });
    expect(loginAllowed(cfg!, "OCTOCAT")).toBe(true);
    expect(loginAllowed(cfg!, "mona")).toBe(false);
    expect(isAdminLogin(cfg!, "Octocat")).toBe(true);
    expect(isAdminLogin(cfg!, "hubot")).toBe(false);
    // No allowlist lets everyone through.
    expect(loginAllowed(CONFIG, "anyone")).toBe(true);
  });

  test("an unknown signup policy is refused", () => {
    expect(() => githubConfigFromEnv({ BUHTIG_GITHUB_CLIENT_ID: "id", BUHTIG_GITHUB_CLIENT_SECRET: "s", BUHTIG_GITHUB_SIGNUP: "maybe" })).toThrow(/invalid/);
  });
});

describe("github sign-in against a server", () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startTestServer({ github: { ...CONFIG, signup: "invite" } });
  });
  afterAll(() => srv.cleanup());

  test("usernames are derived, sanitised, de-reserved and de-duplicated", async () => {
    expect(usernameForLogin(srv.ctx.db, "Octocat")).toBe("octocat");
    // GitHub allows characters buhtig does not; they are dropped.
    expect(usernameForLogin(srv.ctx.db, "mo.na+lisa")).toBe("monalisa");
    // Reserved names never win, even when free.
    expect(usernameForLogin(srv.ctx.db, "settings")).toBe("settings-2");
    // Nothing usable left: a generic base, still unique.
    expect(usernameForLogin(srv.ctx.db, "...")).toBe("gh");

    await createUser(srv.ctx.auth, srv.ctx.db, { username: "octocat", email: "octocat@example.com", password: "hunter2hunter2" });
    expect(usernameForLogin(srv.ctx.db, "Octocat")).toBe("octocat-2");
  });

  test("the invite policy only admits an email with a pending invitation", async () => {
    const { db } = srv.ctx;
    db.query("INSERT INTO organization (id, name, slug, createdAt) VALUES ('org', 'Org', 'org', ?)").run(new Date().toISOString());
    const inviter = await createUser(srv.ctx.auth, srv.ctx.db, { username: "inviter", email: "inviter@example.com", password: "hunter2hunter2" });
    const cfg = { ...CONFIG, signup: "invite" as const };
    expect(signupAllowed(cfg, db, "stranger@example.com")).toBe(false);
    expect(signupAllowed({ ...CONFIG, signup: "open" }, db, "stranger@example.com")).toBe(true);
    expect(signupAllowed(CONFIG, db, "stranger@example.com")).toBe(false);

    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const insert = (id: string, email: string, status: string, expiresAt: string) =>
      db
        .query("INSERT INTO invitation (id, organizationId, email, role, teamId, status, expiresAt, createdAt, inviterId) VALUES (?, 'org', ?, 'member', NULL, ?, ?, ?, ?)")
        .run(id, email, status, expiresAt, new Date().toISOString(), inviter.id);

    insert("i1", "invited@example.com", "pending", future);
    insert("i2", "stale@example.com", "pending", past);
    insert("i3", "rejected@example.com", "rejected", future);
    expect(signupAllowed(cfg, db, "INVITED@example.com")).toBe(true);
    expect(signupAllowed(cfg, db, "stale@example.com")).toBe(false);
    expect(signupAllowed(cfg, db, "rejected@example.com")).toBe(false);
  });

  test("the login screen is told GitHub is on, and sign-in redirects to GitHub", async () => {
    const providers = await (await srv.fetch("/api/v1/auth/providers")).json();
    expect(providers).toEqual({ password: true, github: true });

    const res = await srv.fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json", origin: srv.url },
      body: JSON.stringify({ provider: "github", callbackURL: "/" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; redirect: boolean };
    expect(body.redirect).toBe(true);
    const url = new URL(body.url);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe(CONFIG.clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(`${srv.url}/api/auth/callback/github`);
  });
});

describe("with no GitHub app configured", () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startTestServer({ github: null });
  });
  afterAll(() => srv.cleanup());

  test("the provider is off and sign-in with it fails", async () => {
    expect(await (await srv.fetch("/api/v1/auth/providers")).json()).toEqual({ password: true, github: false });
    const res = await srv.fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json", origin: srv.url },
      body: JSON.stringify({ provider: "github", callbackURL: "/" }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
