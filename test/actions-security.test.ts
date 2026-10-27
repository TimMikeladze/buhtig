import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { hashToken } from "../src/auth/compare.ts";
import { reserveCache } from "../src/services/artifacts.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";
let srv: TestServer;
const token = "bhj_security-test";
let runId: number;
let jobId: number;
const base = "/api/v1/actions-results";
const cache = "/api/v1/actions-cache/_apis/artifactcache/caches";
const service = "github.actions.results.api.v1.CacheService";
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
async function call(method: string, body: unknown) {
  return srv.fetch(`${base}/twirp/${service}/${method}`, { method: "POST", headers, body: JSON.stringify(body) });
}
async function reserve(key: string) {
  const response = await call("CreateCacheEntry", { key, version: "v" });
  expect(response.status).toBe(200);
  const body = await response.json() as { signed_upload_url: string };
  return { url: body.signed_upload_url, id: Number(new URL(body.signed_upload_url).pathname.split("/").at(-1)) };
}
beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "security", email: "security@example.com", password: "password-security" });
  for (const name of ["one", "two"]) srv.ctx.db.query("INSERT INTO repos (owner_user_id, name) VALUES (?, ?)").run(user.id, name);
  runId = Number(srv.ctx.db.query("INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, ref, sha, run_number) VALUES (1, 'ci.yml', 'CI', '', 'push', 'refs/heads/main', ?, 1)").run("a".repeat(40)).lastInsertRowid);
  jobId = Number(srv.ctx.db.query("INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, status, token_hash, lease_expires_at) VALUES (?, 'build', 'build', 'Build', 'in_progress', ?, ?)").run(runId, hashToken(token), new Date(Date.now() + 3_600_000).toISOString()).lastInsertRowid);
});
afterAll(async () => { await srv.cleanup(); });
test("cache writes reject another repository and another ref", async () => {
  for (const [repo, ref] of [[2, "refs/heads/main"], [1, "refs/heads/other"]] as const) {
    const path = join(srv.dataDir, `foreign-${repo}-${ref.split('/').at(-1)}`);
    await Bun.write(path, "original");
    const id = Number(srv.ctx.db.query("INSERT INTO actions_caches (repo_id, scope, key, version, path) VALUES (?, ?, ?, 'v', ?)").run(repo, ref, path, path).lastInsertRowid);
    const result = await srv.fetch(`${cache}/${id}`, { method: "PATCH", headers: { ...headers, "content-range": "bytes 0-3/4" }, body: "evil" });
    expect(result.status).toBe(403);
    expect(await Bun.file(path).text()).toBe("original");
    expect((await srv.fetch(`${cache}/${id}`, { method: "POST", headers, body: "{}" })).status).toBe(403);
  }
});
test("a cache reservation cannot be taken over by another job", async () => {
  await reserve("reserved");
  const otherToken = "bhj_other-security";
  srv.ctx.db.query("INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, status, token_hash, lease_expires_at) VALUES (?, 'other', 'other', 'Other', 'in_progress', ?, ?)").run(runId, hashToken(otherToken), new Date(Date.now() + 3_600_000).toISOString());
  const result = await srv.fetch(`${base}/twirp/${service}/CreateCacheEntry`, { method: "POST", headers: { ...headers, authorization: `Bearer ${otherToken}` }, body: JSON.stringify({ key: "reserved", version: "v" }) });
  expect(result.status).toBe(409);
});
test("simultaneous cache reservations have one owner", async () => {
  const responses = await Promise.all([token, "bhj_other-security"].map((value) => srv.fetch(`${base}/twirp/${service}/CreateCacheEntry`, { method: "POST", headers: { ...headers, authorization: `Bearer ${value}` }, body: JSON.stringify({ key: "concurrent", version: "v" }) })));
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  const results = await Promise.allSettled(["one", "two"].map((reservation) => reserveCache(srv.ctx.db, srv.dataDir, { repoId: 1, scope: "refs/heads/main", key: "concurrent-direct", version: "v", reservation })));
  const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  expect(rejected.reason).toMatchObject({ code: "conflict" });
});
test("a dead job reservation is reclaimed without reviving its old upload URL", async () => {
  const first = await reserve("reclaim");
  await fetch(first.url, { method: "PUT", body: "old-data" });
  const previous = (srv.ctx.db.query("SELECT lease_expires_at FROM workflow_jobs WHERE id = ?").get(jobId) as { lease_expires_at: string }).lease_expires_at;
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1).toISOString(), jobId);
  let newURL = "";
  try {
    const response = await srv.fetch(`${base}/twirp/${service}/CreateCacheEntry`, { method: "POST", headers: { ...headers, authorization: "Bearer bhj_other-security" }, body: JSON.stringify({ key: "reclaim", version: "v" }) });
    expect(response.status).toBe(200);
    newURL = (await response.json() as { signed_upload_url: string }).signed_upload_url;
  } finally { srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(previous, jobId); }
  expect((await fetch(first.url, { method: "PUT", body: "stale" })).status).toBe(403);
  expect((await fetch(newURL, { method: "PUT", body: "new-data" })).status).toBe(201);
  const finalize = await srv.fetch(`${base}/twirp/${service}/FinalizeCacheEntry`, { method: "POST", headers: { ...headers, authorization: "Bearer bhj_other-security" }, body: JSON.stringify({ key: "reclaim", version: "v" }) });
  expect(finalize.status).toBe(200);
  const row = srv.ctx.db.query("SELECT path FROM actions_caches WHERE id = ?").get(first.id) as { path: string };
  expect(await Bun.file(row.path).text()).toBe("new-data");
});
test("finalized caches reject legacy and signed upload mutations", async () => {
  const entry = await reserve("immutable");
  expect((await fetch(entry.url, { method: "PUT", body: "original" })).status).toBe(201);
  expect((await call("FinalizeCacheEntry", { key: "immutable", version: "v" })).status).toBe(200);
  expect((await fetch(entry.url, { method: "PUT", body: "changed" })).status).toBe(409);
  expect((await srv.fetch(`${cache}/${entry.id}`, { method: "PATCH", headers: { ...headers, "content-range": "bytes 0-6/7" }, body: "changed" })).status).toBe(409);
});
test("signed URLs bind their HTTP operation and expire", async () => {
  const entry = await reserve("signed");
  await fetch(entry.url, { method: "PUT", body: "original" });
  expect((await fetch(entry.url)).status).toBe(403);
  await call("FinalizeCacheEntry", { key: "signed", version: "v" });
  const result = await call("GetCacheEntryDownloadURL", { key: "signed", version: "v" });
  const download = (await result.json() as { signed_download_url: string }).signed_download_url;
  expect((await fetch(download, { method: "PUT", body: "changed" })).status).toBe(403);
  const expired = new URL(download);
  const expiry = Number(expired.searchParams.get("expires"));
  expect(expiry).toBeGreaterThan(Date.now());
  const now = Date.now;
  Date.now = () => expiry + 1;
  try { expect((await fetch(download)).status).toBe(403); } finally { Date.now = now; }
});
test("uploads enforce stream, aggregate block, and range limits without publishing partial data", async () => {
  const previous = Bun.env.BUHTIG_MAX_BLOB_BYTES;
  Bun.env.BUHTIG_MAX_BLOB_BYTES = "8";
  try {
    const entry = await reserve("bounded");
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("12345")); controller.enqueue(new TextEncoder().encode("67890")); controller.close(); } });
    expect((await fetch(entry.url, { method: "PUT", body: stream })).status).toBe(413);
    const row = srv.ctx.db.query("SELECT path FROM actions_caches WHERE id = ?").get(entry.id) as { path: string };
    expect(await Bun.file(row.path).exists()).toBe(false);
    expect((await fetch(`${entry.url}&comp=block&blockid=a`, { method: "PUT", body: "12345" })).status).toBe(201);
    expect((await fetch(`${entry.url}&comp=block&blockid=b`, { method: "PUT", body: "67890" })).status).toBe(413);
    expect((await fetch(`${entry.url}&comp=blocklist`, { method: "PUT", body: "<BlockList><Latest>a</Latest><Latest>a</Latest></BlockList>" })).status).toBe(413);
    expect(await Bun.file(row.path).exists()).toBe(false);
    expect((await srv.fetch(`${cache}/${entry.id}`, { method: "PATCH", headers: { ...headers, "content-range": "bytes 7-8/9" }, body: "12" })).status).toBe(413);
    expect((await srv.fetch(`${cache}/${entry.id}`, { method: "PATCH", headers: { ...headers, "content-range": "bytes 0-1/2" }, body: "123" })).status).toBe(400);
  } finally { if (previous === undefined) delete Bun.env.BUHTIG_MAX_BLOB_BYTES; else Bun.env.BUHTIG_MAX_BLOB_BYTES = previous; }
});
test("oversized chunked protocol bodies cannot create artifacts or cache reservations", async () => {
  const counts = () => srv.ctx.db.query("SELECT (SELECT count(*) FROM actions_artifacts) AS artifacts, (SELECT count(*) FROM actions_caches) AS caches").get();
  for (const path of [`${base}/twirp/github.actions.results.api.v1.ArtifactService/CreateArtifact`, `${base}/twirp/${service}/CreateCacheEntry`, cache]) {
    const before = counts();
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"name":"oversized","extra":"'));
      controller.enqueue(new TextEncoder().encode("x".repeat(1024 * 1024)));
      controller.enqueue(new TextEncoder().encode('"}'));
      controller.close();
    } });
    const response = await srv.fetch(path, { method: "POST", headers, body: stream });
    expect(response.status).toBe(413);
    expect(counts()).toEqual(before);
  }
});
test("malformed protocol JSON returns 400 without creating rows", async () => {
  const before = srv.ctx.db.query("SELECT (SELECT count(*) FROM actions_artifacts) AS artifacts, (SELECT count(*) FROM actions_caches) AS caches").get();
  for (const path of [`${base}/twirp/github.actions.results.api.v1.ArtifactService/CreateArtifact`, `${base}/twirp/${service}/CreateCacheEntry`, cache]) {
    const response = await srv.fetch(path, { method: "POST", headers, body: '{"name":' });
    expect(response.status).toBe(400);
    expect(srv.ctx.db.query("SELECT (SELECT count(*) FROM actions_artifacts) AS artifacts, (SELECT count(*) FROM actions_caches) AS caches").get()).toEqual(before);
  }
});
test("protocols that support an empty request body still accept it", async () => {
  const response = await srv.fetch(`${base}/twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts`, { method: "POST", headers });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ artifacts: [] });
});
test("a signed upload stops working when its job lease expires", async () => {
  const entry = await reserve("leased");
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1).toISOString(), jobId);
  expect((await fetch(entry.url, { method: "PUT", body: "changed" })).status).toBe(403);
});
