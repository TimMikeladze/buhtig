import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git } from "../src/git/exec.ts";
import { createRemote, getMirror, hydrateMirror } from "../src/services/mirrors.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let up: TestServer;
let down: TestServer;
let token: string;
const api = (method: string, path: string, body?: unknown) => down.fetch(`/api/v1${path}`, {
  method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const ok = async (args: string[], cwd?: string) => {
  const result = await runGit(args, { cwd });
  if (result.code) throw new Error(result.stderr);
  return result.stdout.trim();
};

beforeAll(async () => {
  up = await startTestServer({ mirrorScheduler: false });
  down = await startTestServer({ mirrorScheduler: false });
  const sourceUser = await createUser(up.ctx.auth, up.ctx.db, { username: "source", email: "source@example.com", password: "fixture-password" });
  const user = await createUser(down.ctx.auth, down.ctx.db, { username: "owner", email: "owner@example.com", password: "fixture-password", isAdmin: true });
  token = createToken(down.ctx.db, user.id, { name: "fixture" }).token;
  const sourceToken = createToken(up.ctx.db, sourceUser.id, { name: "fixture" }).token;
  expect((await up.fetch("/api/v1/user/repos", {
    method: "POST", headers: { authorization: `Bearer ${sourceToken}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "repo", visibility: "public" }),
  })).status).toBe(201);
  const sourceRepo = getRepo(up.ctx.db, "source", "repo")!;
  await git(["config", "uploadpack.allowFilter", "true"], { cwd: repoDir(up.dataDir, sourceRepo) });
  const work = join(up.tmp, "work");
  await mkdir(work);
  await ok(["init", "--quiet", "--initial-branch=main"], work);
  await writeFile(join(work, "file.txt"), "fixture contents\n");
  await ok(["add", "."], work);
  await ok(["commit", "--quiet", "-m", "fixture"], work);
  const url = new URL(`${up.url}/source/repo.git`);
  url.username = "source";
  url.password = sourceToken;
  await ok(["push", "--quiet", url.href, "main"], work);
});
afterAll(async () => { await up.cleanup(); await down.cleanup(); });

async function createPartial(name: string, url = `${up.url}/source/repo.git`, remote?: string) {
  const result = await api("POST", "/user/repos", { name, visibility: "public", mirror: { url, remote, mode: "minimal" } });
  expect(result.status).toBe(201);
  const repo = getRepo(down.ctx.db, "owner", name)!;
  expect(getMirror(down.ctx.db, repo.id)?.last_error).toBeNull();
  expect(getMirror(down.ctx.db, repo.id)?.hydrated_at).toBeNull();
  return repo;
}

function proxyFixture(intercept: (req: Request) => Promise<Response | null>) {
  return Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const intercepted = await intercept(req);
    if (intercepted) return intercepted;
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    headers.delete("authorization");
    return fetch(`${up.url}${url.pathname}${url.search}`, { method: req.method, headers, body: req.body, duplex: "half" } as RequestInit);
  } });
}

test("hydration fetches the validated DB URL instead of a stale on-disk upstream", async () => {
  const repo = await createPartial("stale");
  let staleRequests = 0;
  let checkedRequests = 0;
  const stale = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { staleRequests++; return new Response("stale", { status: 404 }); } });
  const checked = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { checkedRequests++; return new Response("checked", { status: 404 }); } });
  try {
    await git(["remote", "set-url", "upstream", `${stale.url}stale.git`], { cwd: repoDir(down.dataDir, repo) });
    down.ctx.db.query("UPDATE mirrors SET url = ? WHERE repo_id = ?").run(`${checked.url}checked.git`, repo.id);
    const result = await hydrateMirror(down.ctx.db, down.dataDir, repo);
    expect(result.ok).toBe(false);
    expect(staleRequests).toBe(0);
    expect(checkedRequests).toBeGreaterThan(0);
  } finally {
    await stale.stop(true); await checked.stop(true);
  }
});

test("removing an unhydrated mirror retains readable blobs and removes its upstream", async () => {
  const repo = await createPartial("unlink");
  const before = await git(["show", "main:file.txt"], { cwd: repoDir(down.dataDir, repo) });
  expect(before.code).not.toBe(0);
  const removal = await api("DELETE", "/repos/owner/unlink/mirror");
  expect(removal.status).toBe(204);
  const raw = await down.fetch("/api/v1/repos/owner/unlink/raw/main/file.txt");
  expect(raw.status).toBe(200);
  expect(await raw.text()).toBe("fixture contents\n");
  const clone = join(down.tmp, "unlinked-clone");
  await ok(["clone", "--quiet", `${down.url}/owner/unlink.git`, clone]);
  expect(await Bun.file(join(clone, "file.txt")).text()).toBe("fixture contents\n");
  expect((await git(["config", "--get", "remote.upstream.url"], { cwd: repoDir(down.dataDir, repo) })).code).not.toBe(0);
});

test("failed hydration retains the mirror, credential approval and promisor configuration", async () => {
  let failing = false;
  const upstream = proxyFixture(async () => failing ? new Response("fixture failure", { status: 503 }) : null);
  try {
    createRemote(down.ctx.db, { name: "unlink-credential", kind: "git", base_url: upstream.url.href, token: "fixture-token" });
    const repo = await createPartial("unlink-failed", `${upstream.url}source/repo.git`, "unlink-credential");
    const approval = () => down.ctx.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(`mirror-credential:${repo.id}`)?.value;
    const approved = approval();
    expect(approved).toBeDefined();
    failing = true;
    const result = await api("DELETE", "/repos/owner/unlink-failed/mirror");
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(getMirror(down.ctx.db, repo.id)).not.toBeNull();
    expect(approval()).toBe(approved);
    expect((await git(["config", "--get", "remote.upstream.promisor"], { cwd: repoDir(down.dataDir, repo) })).stdout.trim()).toBe("true");
  } finally { await upstream.stop(true); }
});

test("reconfiguration waits for hydration before changing mirror state", async () => {
  let paused = false;
  let entered!: () => void;
  const enteredRequest = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const resume = new Promise<void>((resolve) => { release = resolve; });
  const upstream = proxyFixture(async (req) => {
    if (paused && new URL(req.url).pathname.endsWith("/git-upload-pack")) { entered(); await resume; }
    return null;
  });
  let hydration: Promise<Response> | undefined;
  let change: Promise<Response> | undefined;
  try {
    const repo = await createPartial("serialized", `${upstream.url}source/repo.git`);
    paused = true;
    hydration = down.fetch("/api/v1/repos/owner/serialized/raw/main/file.txt");
    await Promise.race([enteredRequest, Bun.sleep(2000).then(() => { throw new Error("hydration did not reach the fixture"); })]);
    change = api("PUT", "/repos/owner/serialized/mirror", { url: `${up.url}/source/repo.git`, mode: "minimal" });
    const completedBeforeHydration = await Promise.race([change.then(() => true), Bun.sleep(50).then(() => false)]);
    release();
    expect(completedBeforeHydration).toBe(false);
    expect((await hydration).status).toBe(200);
    expect((await change).status).toBe(200);
    expect(getMirror(down.ctx.db, repo.id)?.url).toBe(`${up.url}/source/repo.git`);
  } finally {
    release();
    await Promise.allSettled([hydration, change]);
    await upstream.stop(true);
  }
});

test("switching a partial mirror to full hydrates it before an immediate raw read", async () => {
  const repo = await createPartial("full-on-read");
  expect((await api("PUT", "/repos/owner/full-on-read/mirror", { url: `${up.url}/source/repo.git`, mode: "full" })).status).toBe(200);
  const raw = await down.fetch("/api/v1/repos/owner/full-on-read/raw/main/file.txt");
  expect(raw.status).toBe(200);
  expect(await raw.text()).toBe("fixture contents\n");
  expect(getMirror(down.ctx.db, repo.id)?.hydrated_at).toBeTruthy();
});

test("syncing a partial-to-full transition refetches the previously omitted blobs", async () => {
  const repo = await createPartial("full-on-sync");
  expect((await api("PUT", "/repos/owner/full-on-sync/mirror", { url: `${up.url}/source/repo.git`, mode: "full" })).status).toBe(200);
  expect((await api("POST", "/repos/owner/full-on-sync/mirror/sync")).status).toBe(200);
  const blob = await git(["show", "main:file.txt"], { cwd: repoDir(down.dataDir, repo) });
  expect(blob.code).toBe(0);
  expect(blob.stdout).toBe("fixture contents\n");
  expect(getMirror(down.ctx.db, repo.id)?.hydrated_at).toBeTruthy();
});

test("a failed partial-to-full hydration remains pending and retries after upstream recovery", async () => {
  let failing = false;
  const upstream = proxyFixture(async () => failing ? new Response("fixture failure", { status: 503 }) : null);
  try {
    const url = `${upstream.url}source/repo.git`;
    const repo = await createPartial("full-retry", url);
    failing = true;
    expect((await api("PUT", "/repos/owner/full-retry/mirror", { url, mode: "full" })).status).toBe(200);
    expect((await hydrateMirror(down.ctx.db, down.dataDir, repo)).ok).toBe(false);
    expect(getMirror(down.ctx.db, repo.id)?.hydrated_at).toBeNull();
    expect(getMirror(down.ctx.db, repo.id)?.last_error).not.toBeNull();
    failing = false;
    expect((await api("POST", "/repos/owner/full-retry/mirror/sync")).status).toBe(200);
    const raw = await down.fetch("/api/v1/repos/owner/full-retry/raw/main/file.txt");
    expect(raw.status).toBe(200);
    expect(await raw.text()).toBe("fixture contents\n");
    expect(getMirror(down.ctx.db, repo.id)?.hydrated_at).toBeTruthy();
  } finally { await upstream.stop(true); }
});
