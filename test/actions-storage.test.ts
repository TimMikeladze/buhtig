import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sweepStorage } from "../src/services/artifacts.ts";
import { createRegistrationToken } from "../src/services/runners.ts";
import { listRuns } from "../src/services/runs.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

const WORKFLOW = `name: CI
on: push
jobs:
  build:
    runs-on: [self-hosted, linux]
    steps:
      - run: echo hi
`;

const ARTIFACT_SERVICE = "github.actions.results.api.v1.ArtifactService";
const CACHE_SERVICE = "github.actions.results.api.v1.CacheService";

async function api(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** One twirp call, as the official actions make them. */
async function twirp(token: string, service: string, method: string, body: unknown): Promise<any> {
  const res = await srv.fetch(`/api/v1/actions-results/twirp/${service}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function pushWorkflow(file: string, content: string): Promise<void> {
  await mkdir(join(work, ".github/workflows"), { recursive: true });
  await writeFile(join(work, file), content);
  for (const args of [["add", "."], ["commit", "--quiet", "-m", "change"]]) {
    const res = await runGit(args, { cwd: work, env: IDENT });
    if (res.code !== 0) throw new Error(res.stderr);
  }
  const url = new URL(`${srv.url}/acme/widgets.git`);
  url.username = "olivia";
  url.password = tokens.olivia!;
  const pushed = await runGit(["push", "--quiet", url.toString(), "HEAD:main"], { cwd: work, env: IDENT });
  if (pushed.code !== 0) throw new Error(pushed.stderr);
}

/** Pushes, waits for the run, and takes its one job — returning the job token the runtime uses. */
async function jobToken(marker: string): Promise<{ token: string; runId: number; jobId: number }> {
  await writeFile(join(work, `${marker}.txt`), marker);
  await pushWorkflow(".github/workflows/ci.yml", WORKFLOW);
  const end = Date.now() + 8000;
  let runId = 0;
  for (;;) {
    const runs = listRuns(srv.ctx.db, 1);
    if (runs.length > 0 && runs[0]!.status === "queued") {
      runId = runs[0]!.id;
      break;
    }
    if (Date.now() > end) throw new Error("timed out waiting for a queued run");
    await Bun.sleep(20);
  }
  const { token: registration } = createRegistrationToken(srv.ctx.db, { type: "instance" });
  const registered = await srv.fetch("/api/v1/runners/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ registration_token: registration, name: marker, labels: ["linux"] }),
  });
  const runnerToken = ((await registered.json()) as { token: string }).token;
  const acquired = await srv.fetch("/api/v1/runners/jobs/acquire", {
    method: "POST",
    headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json" },
    body: JSON.stringify({ wait_ms: 2000 }),
  });
  const assignment = (await acquired.json()) as { token: string; job: { id: number; run_id: number } };
  return { token: assignment.token, runId: assignment.job.run_id, jobId: assignment.job.id };
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "olivia", email: "olivia@example.com", password: "password-olivia" });
  tokens.olivia = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await runGit(["init", "--quiet", "--initial-branch=main"], { cwd: work });
});
afterAll(async () => {
  await srv.cleanup();
});

describe("artifacts", () => {
  test("create, upload, finalize, list and download — the v4 path end to end", async () => {
    const job = await jobToken("artifact");
    const created = await twirp(job.token, ARTIFACT_SERVICE, "CreateArtifact", {
      workflow_run_backend_id: String(job.runId),
      workflow_job_run_backend_id: String(job.jobId),
      name: "dist",
      version: 4,
    });
    expect(created.ok).toBe(true);

    const payload = new TextEncoder().encode("PK-not-really-a-zip-but-bytes-are-bytes");
    const uploaded = await fetch(created.signed_upload_url, { method: "PUT", body: payload, headers: { "x-ms-blob-type": "BlockBlob" } });
    expect(uploaded.status).toBe(201);

    const finalized = await twirp(job.token, ARTIFACT_SERVICE, "FinalizeArtifact", {
      workflow_run_backend_id: String(job.runId),
      workflow_job_run_backend_id: String(job.jobId),
      name: "dist",
      size: payload.length,
      hash: { value: "sha256:abc" },
    });
    expect(Number(finalized.artifact_id)).toBeGreaterThan(0);

    const listed = await twirp(job.token, ARTIFACT_SERVICE, "ListArtifacts", {
      workflow_run_backend_id: String(job.runId),
      workflow_job_run_backend_id: String(job.jobId),
    });
    expect(listed.artifacts).toHaveLength(1);
    expect(listed.artifacts[0]).toMatchObject({ name: "dist", size: String(payload.length) });

    const signed = await twirp(job.token, ARTIFACT_SERVICE, "GetSignedArtifactURL", {
      workflow_run_backend_id: String(job.runId),
      workflow_job_run_backend_id: String(job.jobId),
      name: "dist",
    });
    const downloaded = await fetch(signed.signed_url);
    expect(await downloaded.text()).toBe("PK-not-really-a-zip-but-bytes-are-bytes");
  }, 30_000);

  test("a blob staged as blocks is committed in the order the block list gives", async () => {
    const job = await jobToken("blocks");
    const created = await twirp(job.token, ARTIFACT_SERVICE, "CreateArtifact", { name: "chunks" });
    const url = created.signed_upload_url;
    for (const [id, text] of [
      ["YmxvY2sx", "first-"],
      ["YmxvY2sy", "second-"],
      ["YmxvY2sz", "third"],
    ]) {
      const res = await fetch(`${url}&comp=block&blockid=${id}`, { method: "PUT", body: text });
      expect(res.status).toBe(201);
    }
    const list = "<?xml version='1.0'?><BlockList><Latest>YmxvY2sx</Latest><Latest>YmxvY2sy</Latest><Latest>YmxvY2sz</Latest></BlockList>";
    expect((await fetch(`${url}&comp=blocklist`, { method: "PUT", body: list })).status).toBe(201);
    await twirp(job.token, ARTIFACT_SERVICE, "FinalizeArtifact", { name: "chunks" });

    const signed = await twirp(job.token, ARTIFACT_SERVICE, "GetSignedArtifactURL", { name: "chunks" });
    expect(await (await fetch(signed.signed_url)).text()).toBe("first-second-third");
  }, 30_000);

  test("a signed URL cannot be edited into one for another blob, and another run is not visible", async () => {
    const job = await jobToken("scoped");
    const created = await twirp(job.token, ARTIFACT_SERVICE, "CreateArtifact", { name: "private" });
    const url = new URL(created.signed_upload_url);
    const swapped = url.toString().replace(/blobs\/artifacts\/\d+/, "blobs/artifacts/999999");
    expect((await fetch(swapped, { method: "PUT", body: "x" })).status).toBe(403);
    expect((await fetch(url.toString().replace(/sig=[^&]+/, "sig=forged"), { method: "PUT", body: "x" })).status).toBe(403);

    const res = await srv.fetch(`/api/v1/actions-results/twirp/${ARTIFACT_SERVICE}/ListArtifacts`, {
      method: "POST",
      headers: { authorization: `Bearer ${job.token}`, "content-type": "application/json" },
      body: JSON.stringify({ workflow_run_backend_id: "1" }),
    });
    expect(res.status).toBe(403);
    expect((await srv.fetch(`/api/v1/actions-results/twirp/${ARTIFACT_SERVICE}/CreateArtifact`, { method: "POST", body: "{}" })).status).toBe(401);
  }, 30_000);
});

describe("caches", () => {
  test("v2: an entry is written once, restored by prefix, and never overwritten", async () => {
    const first = await jobToken("cache-write");
    const created = await twirp(first.token, CACHE_SERVICE, "CreateCacheEntry", { key: "deps-abc123", version: "v1" });
    expect(created.ok).toBe(true);
    await fetch(created.signed_upload_url, { method: "PUT", body: "cached-bytes" });
    await twirp(first.token, CACHE_SERVICE, "FinalizeCacheEntry", { key: "deps-abc123", version: "v1", size_bytes: 12 });

    // The same key again is refused rather than replaced.
    const again = await twirp(first.token, CACHE_SERVICE, "CreateCacheEntry", { key: "deps-abc123", version: "v1" });
    expect(again.ok).toBe(false);

    const second = await jobToken("cache-read");
    const hit = await twirp(second.token, CACHE_SERVICE, "GetCacheEntryDownloadURL", { key: "deps-zzz", restore_keys: ["deps-"], version: "v1" });
    expect(hit).toMatchObject({ ok: true, matched_key: "deps-abc123" });
    expect(await (await fetch(hit.signed_download_url)).text()).toBe("cached-bytes");

    const miss = await twirp(second.token, CACHE_SERVICE, "GetCacheEntryDownloadURL", { key: "other", version: "v1" });
    expect(miss.ok).toBe(false);
    // A different `version` is a different cache, as it is on GitHub.
    const wrongVersion = await twirp(second.token, CACHE_SERVICE, "GetCacheEntryDownloadURL", { key: "deps-abc123", version: "v2" });
    expect(wrongVersion.ok).toBe(false);
  }, 40_000);

  test("v1: reserve, upload in ranges, commit, and look up", async () => {
    const job = await jobToken("cache-v1");
    const reserve = await srv.fetch("/api/v1/actions-cache/_apis/artifactcache/caches", {
      method: "POST",
      headers: { authorization: `Bearer ${job.token}`, "content-type": "application/json" },
      body: JSON.stringify({ key: "old-style-key", version: "v3", cacheSize: 10 }),
    });
    const { cacheId } = (await reserve.json()) as { cacheId: number };
    expect(cacheId).toBeGreaterThan(0);

    for (const [range, body] of [
      ["bytes 0-4/10", "hello"] as const,
      ["bytes 5-9/10", "world"] as const,
    ]) {
      const res = await srv.fetch(`/api/v1/actions-cache/_apis/artifactcache/caches/${cacheId}`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${job.token}`, "content-range": range, "content-type": "application/octet-stream" },
        body,
      });
      expect(res.status).toBe(204);
    }
    await srv.fetch(`/api/v1/actions-cache/_apis/artifactcache/caches/${cacheId}`, {
      method: "POST",
      headers: { authorization: `Bearer ${job.token}`, "content-type": "application/json" },
      body: JSON.stringify({ size: 10 }),
    });

    const found = await srv.fetch("/api/v1/actions-cache/_apis/artifactcache/cache?keys=old-style-key&version=v3", {
      headers: { authorization: `Bearer ${job.token}` },
    });
    const entry = (await found.json()) as { cacheKey: string; archiveLocation: string };
    expect(entry.cacheKey).toBe("old-style-key");
    expect(await (await fetch(entry.archiveLocation)).text()).toBe("helloworld");

    const cold = await srv.fetch("/api/v1/actions-cache/_apis/artifactcache/cache?keys=nothing&version=v3", {
      headers: { authorization: `Bearer ${job.token}` },
    });
    expect(cold.status).toBe(204);
  }, 40_000);
});

describe("retention", () => {
  test("the sweep drops expired artifacts and idle caches", async () => {
    srv.ctx.db.query("UPDATE actions_artifacts SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    srv.ctx.db.query("UPDATE actions_caches SET last_used_at = '2000-01-01T00:00:00.000Z'").run();
    const swept = await sweepStorage(srv.ctx.db);
    expect(swept.artifacts).toBeGreaterThan(0);
    expect(swept.caches).toBeGreaterThan(0);
    expect(srv.ctx.db.query("SELECT COUNT(*) AS n FROM actions_artifacts").get()).toEqual({ n: 0 });
  });
});
