import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { signBody } from "../src/services/webhooks.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

interface Received {
  headers: Headers;
  body: string;
}

let srv: TestServer;
let receiver: Bun.Server<undefined>;
const received: Received[] = [];
/** Statuses the receiver answers with, consumed in order; 200 once empty. */
let plan: number[] = [];
let delayMs = 0;
const tokens: Record<string, string> = {};
const SECRET = "s3cr3t-value-xyz";
const hookUrl = () => `http://127.0.0.1:${receiver.port}/hook`;

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => r.json();

async function waitFor<T>(fn: () => Promise<T | null | false> | T | null | false, what: string): Promise<T> {
  const end = Date.now() + 8000;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

const deliveries = async (hookId: number) => j(await api("olivia", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries`));
const settled = (hookId: number, n: number) =>
  waitFor(async () => {
    const list = await deliveries(hookId);
    return list.length >= n && list.every((d: { status: string }) => d.status !== "pending") ? list : null;
  }, `${n} settled deliveries`);

const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
let work: string;
async function pushCommit(file: string, branch = "main"): Promise<string> {
  await writeFile(join(work, file), file + "\n");
  for (const args of [["add", "."], ["commit", "--quiet", "-m", `add ${file}`]]) {
    const r = await runGit(args, { cwd: work, env: IDENT });
    if (r.code !== 0) throw new Error(r.stderr);
  }
  const u = new URL(`${srv.url}/acme/widgets.git`);
  u.username = "olivia";
  u.password = tokens.olivia!;
  const r = await runGit(["push", "--quiet", u.toString(), `HEAD:${branch}`], { cwd: work, env: IDENT });
  if (r.code !== 0) throw new Error(r.stderr);
  return (await runGit(["rev-parse", "HEAD"], { cwd: work })).stdout.trim();
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.webhooks.options.retryDelaysMs = [30, 30];
  srv.ctx.webhooks.options.timeoutMs = 300;
  receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      received.push({ headers: req.headers, body: await req.text() });
      if (delayMs) await Bun.sleep(delayMs);
      return new Response(`answer ${received.length}`, { status: plan.shift() ?? 200 });
    },
  });
  for (const name of ["olivia", "wes", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await runGit(["init", "--quiet", "--initial-branch=main"], { cwd: work });
});
afterAll(async () => {
  await receiver.stop(true);
  await srv.cleanup();
});

describe("webhook CRUD", () => {
  test("repo admin only, validated, and the secret is never returned", async () => {
    const path = "/repos/acme/widgets/hooks";
    expect((await api("wes", "GET", path)).status).toBe(403);
    expect((await api("wes", "POST", path, { url: hookUrl() })).status).toBe(403);
    expect((await api("outsider", "GET", path)).status).toBe(404);
    expect((await api(null, "POST", path, { url: hookUrl() })).status).toBe(404);
    expect((await api("olivia", "POST", path, { url: "ftp://x" })).status).toBe(400);
    expect((await api("olivia", "POST", path, { url: "nope" })).status).toBe(400);
    expect((await api("olivia", "POST", path, { url: hookUrl(), events: ["push", "star"] })).status).toBe(400);
    expect((await api("olivia", "POST", path, { url: hookUrl(), events: [] })).status).toBe(400);

    const created = await api("olivia", "POST", path, { url: hookUrl(), secret: SECRET, events: ["push"], active: false });
    expect(created.status).toBe(201);
    const hook = await j(created);
    expect(hook).toMatchObject({ url: hookUrl(), events: ["push"], active: false, has_secret: true });
    expect(JSON.stringify(hook)).not.toContain(SECRET);

    for (const r of [await api("olivia", "GET", path), await api("olivia", "GET", `${path}/${hook.id}`)]) {
      expect(await r.text()).not.toContain(SECRET);
    }
    const patched = await api("olivia", "PATCH", `${path}/${hook.id}`, { events: ["push", "issues"] });
    const patchedText = await patched.text();
    expect(patchedText).not.toContain(SECRET);
    expect(JSON.parse(patchedText)).toMatchObject({ events: ["push", "issues"], has_secret: true, active: false });
    expect(JSON.parse(await (await api("olivia", "PATCH", `${path}/${hook.id}`, { secret: "" })).text()).has_secret).toBe(false);

    expect((await api("olivia", "GET", `${path}/99999`)).status).toBe(404);
    expect((await api("olivia", "DELETE", `${path}/${hook.id}`)).status).toBe(204);
    expect((await api("olivia", "GET", `${path}/${hook.id}`)).status).toBe(404);
  });
});

describe("delivery", () => {
  let hookId: number;
  let firstDelivery: number;

  test("a push reaches the receiver with a signature that verifies against the secret", async () => {
    const hook = await j(await api("olivia", "POST", "/repos/acme/widgets/hooks", { url: hookUrl(), secret: SECRET, events: ["push", "issues"] }));
    hookId = hook.id;
    received.length = 0;
    const sha = await pushCommit("a.txt");

    const list = await settled(hookId, 1);
    expect(received).toHaveLength(1);
    const { headers, body } = received[0]!;
    expect(headers.get("x-buhtig-event")).toBe("push");
    expect(headers.get("x-buhtig-signature-256")).toBe(signBody(SECRET, body));
    const expected = "sha256=" + new Bun.CryptoHasher("sha256", SECRET).update(body).digest("hex");
    expect(headers.get("x-buhtig-signature-256")).toBe(expected);
    expect(headers.get("x-buhtig-delivery")).toBe(list[0].guid);
    expect(headers.get("content-type")).toBe("application/json");

    const payload = JSON.parse(body);
    expect(payload).toMatchObject({
      action: "pushed",
      ref: "refs/heads/main",
      after: sha,
      created: true,
      repository: { full_name: "acme/widgets", default_branch: "main" },
      sender: { username: "olivia" },
    });
    expect(payload.commits[0].id).toBe(sha);
    expect(body).not.toContain(SECRET);

    expect(list[0]).toMatchObject({ event: "push", status: "success", attempts: 1, status_code: 200 });
    firstDelivery = list[0].id;
  });

  test("events the hook did not subscribe to are not delivered", async () => {
    received.length = 0;
    const r = await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "hello" });
    expect(r.status).toBe(201);
    await settled(hookId, 2);
    expect(received.map((x) => x.headers.get("x-buhtig-event"))).toEqual(["issues"]);
    const before = (await deliveries(hookId)).length;
    await api("olivia", "POST", "/repos/acme/widgets/issues/1/comments", { body: "a comment" });
    await Bun.sleep(150);
    expect((await deliveries(hookId)).length).toBe(before);
  });

  test("the delivery log records request, status, response snippet and duration", async () => {
    const d = await j(await api("olivia", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries/${firstDelivery}`));
    expect(d.payload.ref).toBe("refs/heads/main");
    expect(d.attempt_log).toHaveLength(1);
    const a = d.attempt_log[0];
    expect(a).toMatchObject({ attempt: 1, status_code: 200, error: null });
    expect(a.response_snippet).toStartWith("answer ");
    expect(a.duration_ms).toBeGreaterThanOrEqual(0);
    expect(a.request_headers["x-buhtig-event"]).toBe("push");
    expect(JSON.stringify(d)).not.toContain(SECRET);
    expect((await api("olivia", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries/99999`)).status).toBe(404);
    expect((await api("wes", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries`)).status).toBe(403);
  });

  test("a failing receiver is retried with each attempt logged, then succeeds", async () => {
    received.length = 0;
    plan = [500, 503];
    await pushCommit("b.txt");
    const list = await waitFor(async () => {
      const l = await deliveries(hookId);
      return l[0]?.event === "push" && l[0].status === "success" && l[0].id !== firstDelivery ? l : null;
    }, "retried delivery");
    expect(received).toHaveLength(3);
    expect(list[0].attempts).toBe(3);
    const d = await j(await api("olivia", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries/${list[0].id}`));
    expect(d.attempt_log.map((a: { status_code: number }) => a.status_code)).toEqual([500, 503, 200]);
    expect(new Set(received.map((r) => r.headers.get("x-buhtig-delivery"))).size).toBe(1);
  });

  test("retries are bounded: a receiver that always fails ends up failed after 3 attempts", async () => {
    received.length = 0;
    plan = [500, 500, 500, 500, 500];
    await pushCommit("c.txt");
    const list = await waitFor(async () => {
      const l = await deliveries(hookId);
      return l[0]?.status === "failed" ? l : null;
    }, "failed delivery");
    await Bun.sleep(150);
    expect(received).toHaveLength(3);
    expect(list[0]).toMatchObject({ status: "failed", attempts: 3, status_code: 500 });
    plan = [];
  });

  test("a connection error and a timeout are logged as errors", async () => {
    const dead = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
    const deadUrl = `http://127.0.0.1:${dead.port}/`;
    await dead.stop(true);
    const hook = await j(await api("olivia", "POST", "/repos/acme/widgets/hooks", { url: deadUrl, events: ["issues"] }));
    await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "for the dead hook" });
    const list = await settled(hook.id, 1);
    const d = await j(await api("olivia", "GET", `/repos/acme/widgets/hooks/${hook.id}/deliveries/${list[0].id}`));
    expect(d).toMatchObject({ status: "failed", attempts: 3 });
    expect(d.attempt_log[0].status_code).toBeNull();
    expect(d.attempt_log[0].error).toBeTruthy();
    // no secret set: no signature header
    expect(d.attempt_log[0].request_headers["x-buhtig-signature-256"]).toBeUndefined();

    await api("olivia", "PATCH", `/repos/acme/widgets/hooks/${hook.id}`, { url: hookUrl() });
    delayMs = 900;
    await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "slow receiver" });
    const slow = await waitFor(async () => {
      const l = await deliveries(hook.id);
      return l[0]?.status === "failed" && l[0].id !== list[0].id ? l : null;
    }, "timed out delivery");
    delayMs = 0;
    const sd = await j(await api("olivia", "GET", `/repos/acme/widgets/hooks/${hook.id}/deliveries/${slow[0].id}`));
    expect(sd.attempt_log[0].error).toContain("timed out");
  });

  test("redelivery sends the stored payload again as a new delivery", async () => {
    received.length = 0;
    const path = `/repos/acme/widgets/hooks/${hookId}/deliveries/${firstDelivery}`;
    const original = await j(await api("olivia", "GET", path));
    expect((await api("wes", "POST", `${path}/redeliver`)).status).toBe(403);
    const r = await api("olivia", "POST", `${path}/redeliver`);
    expect(r.status).toBe(202);
    const created = await j(r);
    expect(created).toMatchObject({ event: "push", redelivery_of: firstDelivery });
    expect(created.id).not.toBe(firstDelivery);
    expect(created.guid).not.toBe(original.guid);

    await waitFor(async () => (await j(await api("olivia", "GET", `${path.replace(String(firstDelivery), String(created.id))}`))).status === "success", "redelivery");
    expect(received).toHaveLength(1);
    expect(JSON.parse(received[0]!.body)).toEqual(original.payload);
    expect(received[0]!.headers.get("x-buhtig-delivery")).toBe(created.guid);
    expect(received[0]!.headers.get("x-buhtig-signature-256")).toBe(signBody(SECRET, received[0]!.body));

    expect((await api("olivia", "POST", `/repos/acme/widgets/hooks/${hookId}/deliveries/99999/redeliver`)).status).toBe(404);
  });

  test("inactive hooks get nothing, deleted hooks take their log with them, and pagination has a Link header", async () => {
    await api("olivia", "PATCH", `/repos/acme/widgets/hooks/${hookId}`, { active: false });
    const before = (await deliveries(hookId)).length;
    received.length = 0;
    await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "quiet" });
    await Bun.sleep(150);
    expect((await deliveries(hookId)).length).toBe(before);

    const page = await api("olivia", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries?per_page=2`);
    expect(await page.json()).toHaveLength(2);
    expect(page.headers.get("link")).toContain('rel="next"');

    expect((await api("olivia", "DELETE", `/repos/acme/widgets/hooks/${hookId}`)).status).toBe(204);
    expect((await api("olivia", "GET", `/repos/acme/widgets/hooks/${hookId}/deliveries`)).status).toBe(404);
    expect(srv.ctx.db.query("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE hook_id = ?").get(hookId)).toEqual({ n: 0 });
  });

  test("the secret is stored but appears in no API response of the whole run", async () => {
    // hook rows keep it (needed to sign); nothing above returned it, and the log holds only the derived signature
    const row = srv.ctx.db.query<{ secret: string }, []>("SELECT secret FROM webhooks LIMIT 1").get();
    expect(row).not.toBeNull();
    const attempts = srv.ctx.db.query<{ request_headers: string }, []>("SELECT request_headers FROM webhook_attempts").all();
    expect(attempts.length).toBeGreaterThan(0);
    for (const a of attempts) expect(a.request_headers).not.toContain(SECRET);
  });
});
