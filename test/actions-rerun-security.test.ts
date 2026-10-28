import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runRunner } from "../src/runner-cli.ts";
import { createRegistrationToken, finishJob } from "../src/services/runners.ts";
import { cancelRun, getRun, listJobs, listRuns, readLogs } from "../src/services/runs.ts";
import { repoScope, setSecret } from "../src/services/secrets.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

const CALLER = `name: Deploy
on:
  workflow_dispatch:
    inputs:
      target: { type: string, required: true }
      enabled: { type: boolean, default: true }
concurrency:
  group: deploy-\${{ inputs.target }}
  cancel-in-progress: false
jobs:
  reuse:
    uses: ./.github/workflows/build.yml
    with:
      target: \${{ inputs.target }}
    secrets:
      TOKEN: \${{ secrets.ALLOWED }}
  after:
    needs: [reuse]
    runs-on: linux
    steps:
      - run: echo "published=\${{ needs.reuse.outputs.url }} enabled=\${{ inputs.enabled }}"
`;

const CALLED = `name: Build
on:
  workflow_call:
    inputs:
      target: { type: string, required: true }
    secrets:
      TOKEN: { required: true }
    outputs:
      url: { value: "\${{ jobs.pack.outputs.internal }}" }
jobs:
  pack:
    runs-on: linux
    strategy:
      matrix:
        part: [one, two]
    concurrency:
      group: shared-\${{ inputs.target }}
      cancel-in-progress: false
    outputs:
      internal: \${{ steps.out.outputs.internal }}
    steps:
      - id: out
        env:
          PASSED_TOKEN: \${{ secrets.TOKEN }}
          FORBIDDEN_TOKEN: \${{ secrets.FORBIDDEN }}
        run: |
          test -z "$FORBIDDEN_TOKEN"
          test "$PASSED_TOKEN" = "synthetic-allowed"
          echo "internal=\${{ inputs.target }}-\${{ matrix.part }}" >> "$GITHUB_OUTPUT"
          echo "leaf=\${{ inputs.target }}-\${{ matrix.part }}"
`;

interface Assignment {
  job: { id: number; run_id: number; job_key: string; matrix: { part?: string }; exec: { job_key: string; leg_id: string }; attempt: number };
  run: { id: number; sha: string; attempt: number };
  workflow_content: string;
  workflow_path: string;
  contexts: { inputs: Record<string, unknown>; secrets: Record<string, string> };
  token: string;
}

let srv: TestServer;
let proxy: Bun.Server<undefined>;
let work: string;
let token: string;
let runner: string;
const assignments: Assignment[] = [];
const base = "/api/v1/repos/reviewer/fixture/actions";

function api(method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function git(args: string[]): Promise<string> {
  const result = await runGit(args, { cwd: work });
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function push(files: Record<string, string>): Promise<string> {
  for (const [name, content] of Object.entries(files)) await writeFile(join(work, name), content);
  await git(["add", "."]);
  await git(["commit", "--quiet", "-m", "workflow fixture"]);
  const remote = new URL(`${srv.url}/reviewer/fixture.git`);
  remote.username = "reviewer";
  remote.password = token;
  await git(["push", "--quiet", remote.toString(), "HEAD:main"]);
  return git(["rev-parse", "HEAD"]);
}

async function dispatch(target: string): Promise<number> {
  const response = await api("POST", `${base}/workflows/ci.yml/dispatches`, { ref: "main", inputs: { target, enabled: true } });
  expect(response.status).toBe(201);
  return (await response.json() as { id: number }).id;
}

async function replay(id: number): Promise<number> {
  const response = await api("POST", `${base}/runs/${id}/rerun`);
  expect(response.status).toBe(201);
  return (await response.json() as { id: number }).id;
}

async function acquire(): Promise<Assignment | null> {
  const response = await srv.fetch("/api/v1/runners/jobs/acquire", {
    method: "POST", headers: { authorization: `Bearer ${runner}`, "content-type": "application/json" }, body: '{"wait_ms":0}',
  });
  if (response.status === 204) return null;
  expect(response.status).toBe(200);
  return response.json() as Promise<Assignment>;
}

async function complete(assignment: Assignment, conclusion = "success"): Promise<void> {
  const response = await srv.fetch(`/api/v1/runners/jobs/${assignment.job.id}/complete`, {
    method: "POST",
    headers: { authorization: `Bearer ${runner}`, "x-buhtig-job-token": assignment.token, "content-type": "application/json" },
    body: JSON.stringify({ conclusion }),
  });
  expect(response.status).toBe(200);
}

async function runOnce(): Promise<void> {
  await runRunner(["--url", `http://127.0.0.1:${proxy.port}`, "--token", runner, "--once", "--backend", "host", "--unsafe-host", "--data", join(srv.tmp, "runner")]);
  const last = assignments.at(-1)!;
  const job = listJobs(srv.ctx.db, last.job.run_id).find((entry) => entry.id === last.job.id)!;
  expect({ conclusion: job.conclusion, error: job.error, log: readLogs(srv.ctx.db, job.id).map((line) => line.line).join("\n") }).toMatchObject({ conclusion: "success" });
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "reviewer", email: "reviewer@example.test", password: "synthetic-password" });
  token = createToken(srv.ctx.db, user.id, { name: "fixture" }).token;
  expect((await api("POST", "/api/v1/user/repos", { name: "fixture" })).status).toBe(201);
  setSecret(srv.ctx.db, repoScope({ id: 1 }), "ALLOWED", "synthetic-allowed");
  setSecret(srv.ctx.db, repoScope({ id: 1 }), "FORBIDDEN", "synthetic-forbidden");
  const registration = createRegistrationToken(srv.ctx.db, { type: "repo", id: "1" });
  const registered = await srv.fetch("/api/v1/runners/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ registration_token: registration.token, name: "replay-fixture", labels: ["linux"] }),
  });
  expect(registered.status).toBe(201);
  runner = (await registered.json() as { token: string }).token;
  work = join(srv.tmp, "work");
  await mkdir(join(work, ".github", "workflows"), { recursive: true });
  await git(["init", "--quiet", "--initial-branch=main"]);
  await push({ ".github/workflows/ci.yml": CALLER, ".github/workflows/build.yml": CALLED });
  proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    const response = await fetch(new Request(`${srv.url}${url.pathname}${url.search}`, request));
    if (url.pathname.endsWith("/jobs/acquire") && response.status === 200) assignments.push(await response.clone().json() as Assignment);
    return response;
  } });
});

afterAll(async () => {
  await proxy?.stop(true);
  await srv?.cleanup();
});

afterEach(() => {
  for (const run of listRuns(srv.ctx.db, 1)) {
    if (run.status === "completed") continue;
    cancelRun(srv.ctx.db, run.id);
    for (const job of listJobs(srv.ctx.db, run.id)) finishJob(srv.ctx.db, job.id, { conclusion: "cancelled" });
  }
});

test("reruns execute pinned reusable matrix jobs with original inputs, narrowed secrets and call outputs", async () => {
  const original = await dispatch("prod");
  for (let i = 0; i < 3; i++) await runOnce();
  expect(getRun(srv.ctx.db, original)).toMatchObject({ status: "completed", conclusion: "success" });
  const originalAssignment = assignments.find((entry) => entry.job.run_id === original && entry.job.job_key === "reuse / pack")!;
  expect(originalAssignment.contexts.secrets.TOKEN).toBe("synthetic-allowed");
  expect(originalAssignment.contexts.secrets.FORBIDDEN).toBeUndefined();

  await push({ ".github/workflows/build.yml": CALLED.replace("leaf=", "changed-branch="), "marker.txt": "new branch tip\n" });
  const rerun = await replay(original);
  for (let i = 0; i < 3; i++) await runOnce();
  const replayed = assignments.filter((entry) => entry.job.run_id === rerun);
  const leaves = replayed.filter((entry) => entry.job.job_key === "reuse / pack");
  expect(leaves).toHaveLength(2);
  for (const [index, leaf] of leaves.entries()) {
    expect(leaf.workflow_path).toBe(".github/workflows/build.yml");
    expect(leaf.workflow_content).toBe(CALLED);
    expect(leaf.contexts.inputs).toEqual({ target: "prod" });
    expect(leaf.contexts.secrets.TOKEN).toBe("synthetic-allowed");
    expect(leaf.contexts.secrets.ALLOWED).toBeUndefined();
    expect(leaf.contexts.secrets.FORBIDDEN).toBeUndefined();
    expect(leaf.job.matrix).toEqual({ part: index === 0 ? "one" : "two" });
    expect(leaf.job.exec).toEqual({ job_key: "pack", leg_id: `pack (${index === 0 ? "one" : "two"})` });
    expect(leaf.run.sha).toBe(originalAssignment.run.sha);
    expect(leaf.run.attempt).toBe(2);
    expect(leaf.job.attempt).toBe(1);
    expect(leaf.job.id).not.toBe(originalAssignment.job.id);
    expect(leaf.token).not.toBe(originalAssignment.token);
  }
  expect(getRun(srv.ctx.db, rerun)).toMatchObject({ status: "completed", conclusion: "success", inputs_json: '{"target":"prod","enabled":true}' });
  const after = listJobs(srv.ctx.db, rerun).find((job) => job.job_key === "after")!;
  expect(readLogs(srv.ctx.db, after.id).map((line) => line.line).join("\n")).toContain("published=prod-two enabled=true");
}, 30_000);

test("rerun acquisition never widens a reusable job's secret mapping", async () => {
  const id = await dispatch("secrets");
  for (const job of listJobs(srv.ctx.db, id)) finishJob(srv.ctx.db, job.id, { conclusion: "success" });
  const rerun = await replay(id);
  const assignment = (await acquire())!;
  expect(assignment.job.run_id).toBe(rerun);
  expect(assignment.contexts.secrets.TOKEN).toBe("synthetic-allowed");
  expect(assignment.contexts.secrets.FORBIDDEN).toBeUndefined();
  expect(assignment.contexts.secrets.ALLOWED).toBeUndefined();
});

test.each([false, true])("reruns apply workflow concurrency with cancel-in-progress=%s", async (cancel) => {
  const workflow = `on: workflow_dispatch\nconcurrency:\n  group: deployment\n  cancel-in-progress: ${cancel}\njobs:\n  ship:\n    runs-on: linux\n    steps:\n      - run: echo shipping\n`;
  await push({ ".github/workflows/ci.yml": workflow });
  const response = await api("POST", `${base}/workflows/ci.yml/dispatches`, { ref: "main" });
  expect(response.status).toBe(201);
  const original = (await response.json() as { id: number }).id;
  const held = (await acquire())!;
  expect(held.job.run_id).toBe(original);
  const rerun = await replay(original);
  const lease = await srv.fetch(`/api/v1/runners/jobs/${held.job.id}/lease`, {
    method: "POST", headers: { authorization: `Bearer ${runner}`, "x-buhtig-job-token": held.token },
  });
  expect(lease.status).toBe(200);
  expect(await lease.json()).toMatchObject({ cancelled: cancel });
  expect(await acquire()).toBeNull();
  await complete(held, cancel ? "cancelled" : "success");
  const next = (await acquire())!;
  expect(next.job.run_id).toBe(rerun);
  await complete(next);
  expect(getRun(srv.ctx.db, rerun)).toMatchObject({ conclusion: "success" });
});

test.each([false, true])("reruns preserve job concurrency with cancel-in-progress=%s", async (cancel) => {
  const workflow = `on: workflow_dispatch\njobs:\n  ship:\n    runs-on: linux\n    concurrency:\n      group: shared-hardware\n      cancel-in-progress: ${cancel}\n    steps:\n      - run: echo shipping\n`;
  await push({ ".github/workflows/ci.yml": workflow });
  const response = await api("POST", `${base}/workflows/ci.yml/dispatches`, { ref: "main" });
  expect(response.status).toBe(201);
  const original = (await response.json() as { id: number }).id;
  const held = (await acquire())!;
  expect(held.job.run_id).toBe(original);
  const rerun = await replay(original);
  let next = await acquire();
  if (cancel) {
    expect(next?.job.run_id).toBe(rerun);
    const lease = await srv.fetch(`/api/v1/runners/jobs/${held.job.id}/lease`, {
      method: "POST", headers: { authorization: `Bearer ${runner}`, "x-buhtig-job-token": held.token },
    });
    expect(await lease.json()).toMatchObject({ cancelled: true });
  } else {
    expect(next).toBeNull();
  }
  await complete(held, cancel ? "cancelled" : "success");
  next ??= await acquire();
  expect(next?.job.run_id).toBe(rerun);
  await complete(next!);
  expect(getRun(srv.ctx.db, rerun)).toMatchObject({ conclusion: "success" });
});

test.each([false, true])("rerunning a planning failure preserves diagnostics without cancelling healthy work (legacy empty=%s)", async (empty) => {
  const workflow = `on: workflow_dispatch\nconcurrency:\n  group: deployment\n  cancel-in-progress: true\njobs:\n  ship:\n    runs-on: linux\n    steps:\n      - run: echo shipping\n`;
  await push({ ".github/workflows/ci.yml": workflow });
  const healthyResponse = await api("POST", `${base}/workflows/ci.yml/dispatches`, { ref: "main" });
  expect(healthyResponse.status).toBe(201);
  const healthy = (await healthyResponse.json() as { id: number }).id;
  const invalid = workflow.replace("runs-on: linux\n    steps:\n      - run: echo shipping", "uses: ./.github/workflows/missing.yml");
  await push({ ".github/workflows/ci.yml": invalid });
  const failedResponse = await api("POST", `${base}/workflows/ci.yml/dispatches`, { ref: "main" });
  expect(failedResponse.status).toBe(201);
  const failed = (await failedResponse.json() as { id: number }).id;
  expect(getRun(srv.ctx.db, failed)).toMatchObject({ status: "completed", conclusion: "failure" });
  const diagnostic = listJobs(srv.ctx.db, failed)[0]!.error;
  if (empty) srv.ctx.db.query("DELETE FROM workflow_jobs WHERE run_id = ?").run(failed);

  const rerun = await replay(failed);
  expect(getRun(srv.ctx.db, rerun)).toMatchObject({ status: "completed", conclusion: "failure" });
  const jobs = listJobs(srv.ctx.db, rerun);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ job_key: "__plan", status: "completed", conclusion: "failure", token_hash: null });
  expect(jobs[0]!.error).toBe(empty ? "The recorded workflow has no executable jobs" : diagnostic);
  expect(getRun(srv.ctx.db, healthy)).toMatchObject({ status: "queued", conclusion: null });
  const next = (await acquire())!;
  expect(next.job.run_id).toBe(healthy);
  await complete(next);
  expect(getRun(srv.ctx.db, healthy)).toMatchObject({ status: "completed", conclusion: "success" });
});
