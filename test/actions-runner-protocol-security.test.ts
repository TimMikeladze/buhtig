import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { createRepo, type Repo } from "../src/services/repos.ts";
import { acquireJob, createRegistrationToken, registerRunner, sweepLeases, type JobAssignment, type RunnerRow } from "../src/services/runners.ts";
import { cancelRun, getJob, readLogs } from "../src/services/runs.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let repo: Repo;
let runner: RunnerRow;
let runnerToken: string;

beforeAll(async () => {
  srv = await startTestServer({ publicUrl: "https://ci.example.test/" });
  srv.ctx.leases.stop();
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "protocol-owner", email: "protocol@example.test", password: "protocol-password" });
  repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name: user.username }, { name: "private" });
});
beforeEach(() => {
  srv.ctx.db.run("DELETE FROM workflow_runs");
  srv.ctx.db.run("DELETE FROM runners");
  const registration = createRegistrationToken(srv.ctx.db, { type: "repo", id: String(repo.id) });
  ({ runner, token: runnerToken } = registerRunner(srv.ctx.db, registration.token, { name: "protocol-runner" }));
});
afterAll(async () => { await srv.cleanup(); });

function queue(): void {
  const id = Number(srv.ctx.db.query(`INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, ref, sha, run_number)
    VALUES (?, 'ci.yml', 'CI', '', 'push', 'refs/heads/main', ?, 1)`).run(repo.id, "a".repeat(40)).lastInsertRowid);
  srv.ctx.db.query("INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, labels_json) VALUES (?, 'job', 'job', 'Job', '[\"self-hosted\"]')").run(id);
}

function call(assignment: JobAssignment, route: string, body: unknown = {}, token: string | undefined = assignment.token) {
  return srv.fetch(`/api/v1/runners/jobs/${assignment.job.id}/${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json", ...(token ? { "x-buhtig-job-token": token } : {}) },
    body: JSON.stringify(body),
  });
}

test("every runner report is fenced when the same runner reacquires a job", async () => {
  queue();
  const first = acquireJob(srv.ctx.db, runner)!;
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), first.job.id);
  expect(sweepLeases(srv.ctx.db).requeued).toBe(1);
  const second = acquireJob(srv.ctx.db, runner)!;
  expect(second.job.attempts).toBe(2);
  for (const [route, body] of [["lease", {}], ["logs", { lines: [{ line: "stale" }] }], ["steps", { steps: [{ id: "old", name: "old" }] }], ["complete", { conclusion: "success" }]] as const) {
    expect((await call(first, route, body)).status).toBe(404);
    expect((await call(second, route, body, "")).status).toBe(404);
  }
  expect(getJob(srv.ctx.db, second.job.id)).toMatchObject({ status: "in_progress", steps_json: "[]" });
  expect(readLogs(srv.ctx.db, second.job.id)).toEqual([]);
  expect((await call(second, "logs", { lines: [{ line: "current" }] })).status).toBe(200);
  expect((await call(second, "complete", { conclusion: "success" })).status).toBe(200);
});

test("a report rechecks its attempt after waiting for the request body", async () => {
  queue();
  const first = acquireJob(srv.ctx.db, runner)!;
  let resume!: () => void;
  let reading!: () => void;
  const bodyReady = new Promise<void>((resolve) => { resume = resolve; });
  const bodyReading = new Promise<void>((resolve) => { reading = resolve; });
  const body = new ReadableStream<Uint8Array>({ async pull(controller) {
    reading();
    await bodyReady;
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ conclusion: "success" })));
    controller.close();
  } }, { highWaterMark: 0 });
  const response = createApp(srv.ctx).fetch(new Request(`${srv.url}/api/v1/runners/jobs/${first.job.id}/complete`, {
    method: "POST", headers: { authorization: `Bearer ${runnerToken}`, "x-buhtig-job-token": first.token, "content-type": "application/json" }, body,
  }));
  await bodyReading;
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), first.job.id);
  sweepLeases(srv.ctx.db);
  const second = acquireJob(srv.ctx.db, runner)!;
  resume();
  expect((await response).status).toBe(404);
  expect(getJob(srv.ctx.db, second.job.id)!.status).toBe("in_progress");
});

test("expired attempts are rejected and the cancelled holder can still heartbeat and finish", async () => {
  queue();
  const assignment = acquireJob(srv.ctx.db, runner)!;
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), assignment.job.id);
  expect((await call(assignment, "lease")).status).toBe(404);
  srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() + 60000).toISOString(), assignment.job.id);
  cancelRun(srv.ctx.db, assignment.run.id);
  expect(await (await call(assignment, "lease")).json()).toMatchObject({ cancelled: true });
  expect((await call(assignment, "lease", {}, "")).status).toBe(404);
  expect((await call(assignment, "complete", { conclusion: "cancelled" })).status).toBe(200);
});

test("assignment URLs use the configured public origin and keep the hook callback local", async () => {
  queue();
  srv.ctx.db.query("UPDATE workflow_jobs SET if_expr = ? WHERE status = 'queued'").run("github.server_url == 'https://ci.example.test' && github.api_url == 'https://ci.example.test/api/v1'");
  const response = await srv.fetch("/api/v1/runners/jobs/acquire", {
    method: "POST", headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json", host: "attacker.example" }, body: "{\"wait_ms\":0}",
  });
  expect(response.status).toBe(200);
  const assignment = await response.json() as any;
  expect(assignment.server_url).toBe("https://ci.example.test");
  expect(assignment.repository.clone_url).toBe("https://ci.example.test/protocol-owner/private.git");
  expect(assignment.api_url).toBe("https://ci.example.test/api/v1");
  expect(assignment.results_url).toBe("https://ci.example.test/api/v1/actions-results");
  expect(assignment.cache_url).toBe("https://ci.example.test/api/v1/actions-cache/");
  expect(assignment.contexts.github.server_url).toBe("https://ci.example.test");
  expect(assignment.contexts.github.api_url).toBe("https://ci.example.test/api/v1");
  expect(srv.ctx.url).toBe(srv.url);
  expect(srv.ctx.url).toStartWith("http://127.0.0.1:");
});

test("public URL configuration normalizes an origin and rejects ambiguous URL components", () => {
  expect(loadConfig({}, { BUHTIG_PUBLIC_URL: "https://CI.example.test:443/" })).toMatchObject({ publicUrl: "https://ci.example.test" });
  for (const publicUrl of ["ftp://ci.example.test", "https://user:pass@ci.example.test", "https://@ci.example.test", "https://ci.example.test/prefix", "https://ci.example.test/path/..", "https://ci.example.test/?query=1", "https://ci.example.test/#fragment", "not-a-url"]) {
    expect(() => loadConfig({}, { BUHTIG_PUBLIC_URL: publicUrl })).toThrow("BUHTIG_PUBLIC_URL");
  }
});
