import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createToken } from "../src/services/tokens.ts";
import { createUser, getUserByUsername } from "../src/services/users.ts";
import { signIn, startTestServer, type TestServer } from "./helpers.ts";

/** Admin user management: create, promote, ban, reset a password, delete. */
let srv: TestServer;
let adminToken: string;
let plainToken: string;

const api = (token: string, method: string, path: string, body?: unknown) =>
  srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
// biome-ignore lint/suspicious/noExplicitAny: test helper
const j = async (r: Response): Promise<any> => r.json();

beforeAll(async () => {
  srv = await startTestServer();
  const root = await createUser(srv.ctx.auth, srv.ctx.db, { username: "root", email: "root@example.com", password: "rootpass123", isAdmin: true });
  const plain = await createUser(srv.ctx.auth, srv.ctx.db, { username: "plain", email: "plain@example.com", password: "plainpass1" });
  adminToken = createToken(srv.ctx.db, root.id, { name: "t" }).token;
  plainToken = createToken(srv.ctx.db, plain.id, { name: "t" }).token;
});
afterAll(() => srv.cleanup());

describe("admin users", () => {
  test("only admins may list or create", async () => {
    expect((await api(adminToken, "GET", "/admin/users")).status).toBe(200);
    expect((await api(plainToken, "GET", "/admin/users")).status).toBe(403);
    expect((await api(plainToken, "POST", "/admin/users", { username: "eve", email: "e@example.com", password: "password12" })).status).toBe(403);
  });

  test("creating enforces buhtig's name rules", async () => {
    expect((await api(adminToken, "POST", "/admin/users", { username: "api", email: "a@example.com", password: "password12" })).status).toBe(409);
    expect((await api(adminToken, "POST", "/admin/users", { username: "../x", email: "b@example.com", password: "password12" })).status).toBe(400);
    expect((await api(adminToken, "POST", "/admin/users", { username: "ok1", email: "c@example.com", password: "short" })).status).toBe(400);
    expect((await api(adminToken, "POST", "/admin/users", { username: "ok1", email: "c@example.com", password: "password12" })).status).toBe(201);
    expect((await api(adminToken, "POST", "/admin/users", { username: "OK1", email: "d@example.com", password: "password12" })).status).toBe(409);
  });

  test("an admin promotes and demotes, but cannot demote themselves", async () => {
    expect(await j(await api(adminToken, "PATCH", "/admin/users/ok1", { is_admin: true }))).toMatchObject({ username: "ok1", is_admin: true });
    expect(await j(await api(adminToken, "PATCH", "/admin/users/ok1", { is_admin: false }))).toMatchObject({ is_admin: false });
    expect((await api(adminToken, "PATCH", "/admin/users/root", { is_admin: false })).status).toBe(409);
  });

  test("an admin resets a password, which signs that user out", async () => {
    await createUser(srv.ctx.auth, srv.ctx.db, { username: "zoe", email: "zoe@example.com", password: "zoepass123" });
    const cookie = await signIn(srv, "zoe", "zoepass123");
    expect((await srv.fetch("/api/v1/user", { headers: { cookie } })).status).toBe(200);

    expect((await api(adminToken, "POST", "/admin/users/zoe/password", { password: "brandnew123" })).status).toBe(204);
    expect((await srv.fetch("/api/v1/user", { headers: { cookie } })).status).toBe(401);
    expect(await signIn(srv, "zoe", "brandnew123")).toContain("buhtig.session_token=");
  });

  test("deleting a user keeps their issues, attributed to a ghost", async () => {
    const ghostly = await createUser(srv.ctx.auth, srv.ctx.db, { username: "ghostly", email: "g@example.com", password: "ghostpass1" });
    const token = createToken(srv.ctx.db, ghostly.id, { name: "t" }).token;
    expect((await api(token, "POST", "/user/repos", { name: "notes" })).status).toBe(201);
    expect((await api(adminToken, "POST", "/user/repos", { name: "shared", visibility: "public" })).status).toBe(201);
    expect((await api(token, "POST", "/repos/root/shared/issues", { title: "a word from the departed" })).status).toBe(201);

    expect((await api(adminToken, "DELETE", "/admin/users/ghostly")).status).toBe(204);
    expect(getUserByUsername(srv.ctx.db, "ghostly")).toBe(null);
    // Their own repo goes with them; what they wrote in someone else's stays.
    expect((await api(adminToken, "GET", "/repos/ghostly/notes")).status).toBe(404);
    const issue = await j(await api(adminToken, "GET", "/repos/root/shared/issues/1"));
    expect(issue).toMatchObject({ title: "a word from the departed", user: { username: "ghost" } });
    // Their tokens die with them.
    expect((await srv.fetch("/api/v1/user", { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  test("an admin cannot delete themselves", async () => {
    expect((await api(adminToken, "DELETE", "/admin/users/root")).status).toBe(409);
  });
});
