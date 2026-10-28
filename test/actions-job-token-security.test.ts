import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createArtifact, finalizeArtifact, finalizeCache, reserveCache } from "../src/services/artifacts.ts";
import { createRepo, type Repo } from "../src/services/repos.ts";
import { acquireJob, createRegistrationToken, finishJob, heartbeat, registerRunner, sweepLeases, type JobAssignment, type RunnerRow } from "../src/services/runners.ts";
import { cancelRun, getJob } from "../src/services/runs.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let repo: Repo;
let runner: RunnerRow;

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "credential-owner", email: "credential-owner@example.test", password: "credential-password" });
  repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name: user.username }, { name: "private" });
});
beforeEach(() => {
  srv.ctx.db.run("DELETE FROM workflow_runs");
  srv.ctx.db.run("DELETE FROM runners");
  const registration = createRegistrationToken(srv.ctx.db, { type: "repo", id: String(repo.id) });
  runner = registerRunner(srv.ctx.db, registration.token, { name: "credential-runner" }).runner;
});
afterAll(async () => { await srv.cleanup(); });

function acquire(): JobAssignment {
  const db = srv.ctx.db;
  const runId = Number(db.query(`INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, ref, sha, run_number)
    VALUES (?, 'ci.yml', 'CI', '', 'push', 'refs/heads/main', ?, 1)`).run(repo.id, "a".repeat(40)).lastInsertRowid);
  db.query("INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, labels_json) VALUES (?, 'job', 'job', 'Job', '[\"self-hosted\"]')").run(runId);
  return acquireJob(db, runner)!;
}

function call(token: string, service: "ArtifactService" | "CacheService", method: string, body: unknown = {}) {
  return srv.fetch(`/api/v1/actions-results/twirp/github.actions.results.api.v1.${service}/${method}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

async function content(assignment: JobAssignment) {
  const db = srv.ctx.db;
  const artifact = await createArtifact(db, srv.dataDir, { repoId: repo.id, runId: assignment.run.id, name: "build" });
  await Bun.write(artifact.path, "synthetic artifact");
  await finalizeArtifact(db, artifact);
  const cache = await reserveCache(db, srv.dataDir, { repoId: repo.id, scope: "refs/heads/main", key: `deps-${assignment.job.id}`, version: "v1", reservation: `${assignment.job.id}:${assignment.job.token_hash}` });
  await Bun.write(cache.path, "synthetic cache");
  await finalizeCache(db, cache);
  return { artifact, cache };
}

async function downloadURL(assignment: JobAssignment): Promise<string> {
  const response = await call(assignment.token, "ArtifactService", "GetSignedArtifactURL", { name: "build" });
  expect(response.status).toBe(200);
  return (await response.json() as { signed_url: string }).signed_url;
}

async function assertCredentialRejected(assignment: JobAssignment, key: string) {
  expect((await call(assignment.token, "ArtifactService", "ListArtifacts")).status).toBe(401);
  expect((await call(assignment.token, "ArtifactService", "GetSignedArtifactURL", { name: "build" })).status).toBe(401);
  expect((await call(assignment.token, "CacheService", "GetCacheEntryDownloadURL", { key, version: "v1" })).status).toBe(401);
  expect((await call(assignment.token, "ArtifactService", "CreateArtifact", { name: "forbidden" })).status).toBe(401);
  expect((await srv.fetch(`/api/v1/actions-cache/_apis/artifactcache/cache?keys=${key}&version=v1`, { headers: { authorization: `Bearer ${assignment.token}` } })).status).toBe(401);
  expect((await srv.fetch(`/${repo.owner}/${repo.name}.git/info/refs?service=git-upload-pack`, { headers: { authorization: `Bearer ${assignment.token}` } })).status).toBe(401);
}

test("an active job can read its artifacts and branch cache", async () => {
  const assignment = acquire();
  const { cache } = await content(assignment);
  expect(await (await fetch(await downloadURL(assignment))).text()).toBe("synthetic artifact");
  const response = await call(assignment.token, "CacheService", "GetCacheEntryDownloadURL", { key: cache.key, version: "v1" });
  expect(response.status).toBe(200);
  const body = await response.json() as { ok: boolean; signed_download_url: string };
  expect(body.ok).toBe(true);
  expect(await (await fetch(body.signed_download_url)).text()).toBe("synthetic cache");
  expect((await srv.fetch(`/${repo.owner}/${repo.name}.git/info/refs?service=git-upload-pack`, { headers: { authorization: `Bearer ${assignment.token}` } })).status).toBe(200);
});

test("completion revokes the job token and previously issued download capabilities", async () => {
  const assignment = acquire();
  const { cache } = await content(assignment);
  const signed = await downloadURL(assignment);
  finishJob(srv.ctx.db, assignment.job.id, { conclusion: "success" });
  expect(getJob(srv.ctx.db, assignment.job.id)?.token_hash).toBeNull();
  await assertCredentialRejected(assignment, cache.key);
  expect((await fetch(signed)).status).toBe(403);
});

test("old completed rows cannot authorize later trusted cache downloads", async () => {
  const assignment = acquire();
  srv.ctx.db.query("UPDATE workflow_jobs SET status='completed', lease_expires_at=NULL, completed_at=? WHERE id=?").run("2020-01-01T00:00:00.000Z", assignment.job.id);
  const { cache } = await content(assignment);
  await assertCredentialRejected(assignment, cache.key);
});

test.each(["lease", "age", "malformed-age"])("%s expiry blocks every job credential consumer and heartbeat revival", async (kind) => {
  const assignment = acquire();
  const { cache } = await content(assignment);
  const signed = await downloadURL(assignment);
  if (kind === "lease") srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), assignment.job.id);
  else srv.ctx.db.query("UPDATE workflow_jobs SET started_at=?, lease_expires_at=? WHERE id=?").run(kind === "age" ? new Date(Date.now() - 6 * 3_600_000 - 1000).toISOString() : "not-a-date", new Date(Date.now() + 60_000).toISOString(), assignment.job.id);
  expect(heartbeat(srv.ctx.db, assignment.job, runner).cancelled).toBe(true);
  await assertCredentialRejected(assignment, cache.key);
  expect((await fetch(signed)).status).toBe(403);
});

test("cancellation immediately invalidates a running job credential", async () => {
  const assignment = acquire();
  const { cache } = await content(assignment);
  const signed = await downloadURL(assignment);
  cancelRun(srv.ctx.db, assignment.run.id);
  await assertCredentialRejected(assignment, cache.key);
  expect((await fetch(signed)).status).toBe(403);
});

test("cancelling a queued row removes any retained credential hash", () => {
  const assignment = acquire();
  srv.ctx.db.query("UPDATE workflow_jobs SET status='queued' WHERE id=?").run(assignment.job.id);
  cancelRun(srv.ctx.db, assignment.run.id);
  expect(getJob(srv.ctx.db, assignment.job.id)?.token_hash).toBeNull();
});

test("a retried attempt cannot reuse its earlier token or signed download", async () => {
  const assignment = acquire();
  const { cache } = await content(assignment);
  const signed = await downloadURL(assignment);
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), assignment.job.id);
  expect(sweepLeases(srv.ctx.db).requeued).toBe(1);
  const replacement = acquireJob(srv.ctx.db, runner)!;
  expect(replacement.token).not.toBe(assignment.token);
  await assertCredentialRejected(assignment, cache.key);
  expect((await fetch(signed)).status).toBe(403);
  expect(await (await fetch(await downloadURL(replacement))).text()).toBe("synthetic artifact");
});

test("a pre-upgrade signed branch-cache upload cannot write after a run is recognized as a fork PR", async () => {
  const assignment = acquire();
  const response = await call(assignment.token, "CacheService", "CreateCacheEntry", { key: "legacy-main-upload", version: "v1" });
  expect(response.status).toBe(200);
  const { signed_upload_url: signed } = await response.json() as { signed_upload_url: string };
  const payload = { number: 1, pull_request: { number: 1, head: { ref: "feature", repo: "contributor/private" }, base: { ref: "main" } } };
  srv.ctx.db.query("UPDATE workflow_runs SET event='pull_request', event_payload=? WHERE id=?").run(JSON.stringify(payload), assignment.run.id);
  expect((await fetch(signed, { method: "PUT", body: "fork-controlled cache" })).status).toBe(403);
});
