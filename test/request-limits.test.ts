import { expect, test } from "bun:test";
import { Hono } from "hono";
import { limitRequestBody } from "../src/api/body-limit.ts";
import { createApp } from "../src/server.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { createRepo } from "../src/services/repos.ts";
import { startTestServer } from "./helpers.ts";

test("body limiting does not consume unauthenticated request streams", async () => {
  let reads = 0;
  const app = new Hono();
  app.use("*", limitRequestBody());
  app.post("/api/private", (c) => c.text("Unauthorized", 401));
  const response = await app.request("/api/private", { method: "POST", body: new ReadableStream({ pull(controller) { reads++; controller.enqueue(new Uint8Array([1])); } }, { highWaterMark: 0 }) });
  expect(response.status).toBe(401);
  expect(reads).toBe(0);
});

test("JSON limits count streamed bytes regardless of Content-Length and preserve small requests", async () => {
  const srv = await startTestServer();
  try {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "bodyowner", email: "body@example.test", password: "body-password" });
    const token = createToken(srv.ctx.db, user.id, { name: "body" }).token;
    const app = createApp(srv.ctx);
    const bytes = new TextEncoder().encode(JSON.stringify({ name: "x".repeat(1024 * 1024 + 1) }));
    for (const contentLength of [undefined, "1"]) {
      const response = await app.request("/api/v1/user/tokens", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(contentLength ? { "content-length": contentLength } : {}) }, body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) });
      expect(response.status).toBe(413);
    }
    const auth = await app.request("/api/auth/sign-in/username", { method: "POST", headers: { "content-type": "application/json", origin: srv.url }, body: JSON.stringify({ username: "bodyowner", password: "x".repeat(1024 * 1024 + 1) }) });
    expect(auth.status).toBe(413);
    const valid = await srv.fetch("/api/v1/user/tokens", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "small" }) });
    expect(valid.status).toBe(201);
  } finally { await srv.cleanup(); }
});

test("rejected optional fork JSON creates no repository", async () => {
  const srv = await startTestServer();
  try {
    const owner = await createUser(srv.ctx.auth, srv.ctx.db, { username: "forksource", email: "forksource@example.test", password: "fork-password" });
    const caller = await createUser(srv.ctx.auth, srv.ctx.db, { username: "forkcaller", email: "forkcaller@example.test", password: "fork-password" });
    await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: owner.id, name: owner.username }, { name: "source", visibility: "public" });
    const token = createToken(srv.ctx.db, caller.id, { name: "body" }).token;
    const app = createApp(srv.ctx);
    const rows = () => (srv.ctx.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM repos").get()!).n;
    for (const [text, expected] of [[JSON.stringify({ organization: "x".repeat(1024 * 1024 + 1) }), 413], ["{", 400]] as const) {
      const bytes = new TextEncoder().encode(text);
      const response = await app.request("/api/v1/repos/forksource/source/forks", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) });
      expect(response.status).toBe(expected);
      expect(rows()).toBe(1);
    }
  } finally { await srv.cleanup(); }
});
