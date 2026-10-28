import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runRunner } from "../src/runner-cli.ts";
import { createRegistrationToken, sweepLeases } from "../src/services/runners.ts";
import { cancelRun, getJob, getRun, listJobs, listRuns, readLogs } from "../src/services/runs.ts";
import { repoScope, setSecret } from "../src/services/secrets.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const jobTokens = new Map<number, string>();
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

const MATRIX = `name: CI
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [20, 22]
    outputs:
      built: \${{ steps.b.outputs.name }}
    steps:
      - id: b
        run: echo "name=app-\${{ matrix.node }}" >> "$GITHUB_OUTPUT"
  package:
    needs: [build]
    runs-on: [self-hosted, linux]
    steps:
      - run: echo packaging \${{ needs.build.outputs.built }}
`;

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Every test polls briefly rather than holding the default 25 second long poll open. */
async function runnerCall(token: string, path: string, body: unknown = { wait_ms: 2000 }): Promise<Response> {
  const id = Number(/^\/jobs\/(\d+)\//.exec(path)?.[1]);
  const response = await srv.fetch(`/api/v1/runners${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(jobTokens.has(id) ? { "x-buhtig-job-token": jobTokens.get(id)! } : {}) },
    body: JSON.stringify(body),
  });
  if (path === "/jobs/acquire" && response.status === 200) {
    const assignment = await response.clone().json() as { job: { id: number }; token: string };
    jobTokens.set(assignment.job.id, assignment.token);
  }
  return response;
}

async function registerRunner(name: string, labels: string[]): Promise<string> {
  const { token } = createRegistrationToken(srv.ctx.db, { type: "instance" });
  const res = await srv.fetch("/api/v1/runners/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ registration_token: token, name, labels }),
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

async function commitAndPush(files: Record<string, string>): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(work, path, ".."), { recursive: true });
    await writeFile(join(work, path), content);
  }
  for (const args of [["add", "."], ["commit", "--quiet", "-m", "change"]]) {
    const res = await runGit(args, { cwd: work, env: IDENT });
    if (res.code !== 0) throw new Error(res.stderr);
  }
  const url = new URL(`${srv.url}/acme/widgets.git`);
  url.username = "olivia";
  url.password = tokens.olivia!;
  const pushed = await runGit(["push", "--quiet", url.toString(), "HEAD:main"], { cwd: work, env: IDENT });
  if (pushed.code !== 0) throw new Error(pushed.stderr);
  return (await runGit(["rev-parse", "HEAD"], { cwd: work })).stdout.trim();
}

async function waitForRun(n: number) {
  const end = Date.now() + 8000;
  for (;;) {
    const runs = listRuns(srv.ctx.db, 1);
    if (runs.length >= n) return runs[0]!;
    if (Date.now() > end) throw new Error("timed out waiting for a run");
    await Bun.sleep(20);
  }
}

beforeAll(async () => {
  srv = await startTestServer();
  // The sweeper is driven by hand in these tests.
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

describe("the runner protocol", () => {
  test("register, acquire under a lease, log, and complete — with needs gating and secrets", async () => {
    setSecret(srv.ctx.db, repoScope({ id: 1 }), "API_KEY", "super-secret-value");
    await commitAndPush({ ".github/workflows/ci.yml": MATRIX });
    const run = await waitForRun(1);

    const runner = await registerRunner("ci-1", ["linux", "ubuntu-latest"]);
    const first = await runnerCall(runner, "/jobs/acquire");
    expect(first.status).toBe(200);
    const assignment = (await first.json()) as {
      job: { id: number; leg_id: string };
      workflow_content: string;
      contexts: { secrets: Record<string, string>; github: Record<string, unknown> };
      token: string;
      lease_expires_at: string;
    };
    expect(assignment.job.leg_id).toBe("build (20)");
    expect(assignment.workflow_content).toContain("packaging");
    expect(assignment.contexts.secrets.API_KEY).toBe("super-secret-value");
    expect(assignment.contexts.secrets.GITHUB_TOKEN).toBe(assignment.token);
    expect(assignment.contexts.github.run_id).toBe(String(run.id));
    expect(Date.parse(assignment.lease_expires_at)).toBeGreaterThan(Date.now());
    expect(getJob(srv.ctx.db, assignment.job.id)!.status).toBe("in_progress");
    expect(getRun(srv.ctx.db, run.id)!.status).toBe("in_progress");

    // A second runner gets the other leg, never the same one, and never `package` — its needs are open.
    const other = await registerRunner("ci-2", ["linux", "ubuntu-latest"]);
    const second = (await (await runnerCall(other, "/jobs/acquire")).json()) as { job: { id: number; leg_id: string } };
    expect(second.job.leg_id).toBe("build (22)");
    const third = await runnerCall(other, "/jobs/acquire");
    expect(third.status).toBe(204);

    const logs = await runnerCall(runner, `/jobs/${assignment.job.id}/logs`, { lines: [{ line: "hello" }, { line: "oops", stream: "stderr" }] });
    expect(logs.status).toBe(200);
    expect(readLogs(srv.ctx.db, assignment.job.id).map((l) => `${l.stream}:${l.line}`)).toEqual(["stdout:hello", "stderr:oops"]);

    await runnerCall(runner, `/jobs/${assignment.job.id}/complete`, { conclusion: "success", outputs: { built: "app-20" } });
    await runnerCall(other, `/jobs/${second.job.id}/complete`, { conclusion: "success", outputs: { built: "app-22" } });

    // Only now is `package` eligible — and only for a runner carrying its labels.
    // `package` asks for self-hosted + linux; a runner without them never sees it.
    const noLabels = await registerRunner("mac", ["macos"]);
    expect((await runnerCall(noLabels, "/jobs/acquire")).status).toBe(204);
    const packaged = (await (await runnerCall(runner, "/jobs/acquire")).json()) as { job: { leg_id: string; id: number }; contexts: { needs: Record<string, { result: string; outputs: Record<string, string> }> } };
    expect(packaged.job.leg_id).toBe("package");
    expect(packaged.contexts.needs.build).toMatchObject({ result: "success" });
    expect(packaged.contexts.needs.build!.outputs.built).toBe("app-22");

    await runnerCall(runner, `/jobs/${packaged.job.id}/complete`, { conclusion: "success" });
    expect(getRun(srv.ctx.db, run.id)).toMatchObject({ status: "completed", conclusion: "success" });
  }, 20_000);

  test("a lease that expires puts the job back on the queue", async () => {
    await commitAndPush({ "again.txt": "1\n" });
    const run = await waitForRun(2);
    const runner = await registerRunner("flaky", ["linux", "ubuntu-latest"]);
    const taken = (await (await runnerCall(runner, "/jobs/acquire")).json()) as { job: { id: number } };

    srv.ctx.db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), taken.job.id);
    expect(sweepLeases(srv.ctx.db).requeued).toBe(1);
    const back = getJob(srv.ctx.db, taken.job.id)!;
    expect(back).toMatchObject({ status: "queued", runner_id: null, attempts: 1 });

    // The dead runner's token no longer belongs to that job, so its reports are refused.
    expect((await runnerCall(runner, `/jobs/${taken.job.id}/complete`, { conclusion: "success" })).status).toBe(404);
    for (const job of listJobs(srv.ctx.db, run.id)) srv.ctx.db.query("UPDATE workflow_jobs SET status = 'completed', conclusion = 'skipped' WHERE id = ?").run(job.id);
  }, 20_000);

  test("cancelling a run tells the holder to stop at its next heartbeat", async () => {
    await commitAndPush({ "cancel.txt": "1\n" });
    const run = await waitForRun(3);
    const runner = await registerRunner("cancelled", ["linux", "ubuntu-latest"]);
    const taken = (await (await runnerCall(runner, "/jobs/acquire")).json()) as { job: { id: number } };

    const beat = (await (await runnerCall(runner, `/jobs/${taken.job.id}/lease`)).json()) as { cancelled: boolean };
    expect(beat.cancelled).toBe(false);

    cancelRun(srv.ctx.db, run.id);
    const afterCancel = (await (await runnerCall(runner, `/jobs/${taken.job.id}/lease`)).json()) as { cancelled: boolean };
    expect(afterCancel.cancelled).toBe(true);
    expect(listJobs(srv.ctx.db, run.id).filter((j) => j.status === "completed").every((j) => j.conclusion === "cancelled")).toBe(true);

    await runnerCall(runner, `/jobs/${taken.job.id}/complete`, { conclusion: "cancelled" });
    expect(getRun(srv.ctx.db, run.id)).toMatchObject({ status: "completed", conclusion: "cancelled" });
  }, 20_000);

  test("an unknown runner token is a 401 and someone else's job is a 404", async () => {
    expect((await runnerCall("bhr_nope", "/jobs/acquire")).status).toBe(401);
    const runner = await registerRunner("nosy", ["linux"]);
    expect((await runnerCall(runner, "/jobs/999999/logs", { lines: [] })).status).toBe(404);
  });
});

describe("the runner daemon", () => {
  test("takes a job end to end: clones with the job token, runs the steps, reports the conclusion", async () => {
    const workflow = `name: E2E
on: push
jobs:
  say:
    runs-on: ubuntu-latest
    steps:
      - id: one
        run: |
          echo "hello from $(cat marker.txt)"
          echo "value=42" >> "$GITHUB_OUTPUT"
      - run: echo "secret is \${{ secrets.API_KEY }}"
`;
    await commitAndPush({ ".github/workflows/e2e.yml": workflow, "marker.txt": "the-checkout\n" });
    const run = await (async () => {
      const end = Date.now() + 8000;
      for (;;) {
        const found = listRuns(srv.ctx.db, 1, { workflowPath: ".github/workflows/e2e.yml" })[0];
        if (found) return found;
        if (Date.now() > end) throw new Error("timed out waiting for the e2e run");
        await Bun.sleep(20);
      }
    })();
    // The older runs are already resolved; leave only this one queued.
    for (const other of listRuns(srv.ctx.db, 1)) {
      if (other.id !== run.id) cancelRun(srv.ctx.db, other.id);
    }

    const token = await registerRunner("daemon", ["linux", "ubuntu-latest"]);
    const reports: string[] = [];
    const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/logs")) await Bun.sleep(100);
      if (/\/(logs|complete)$/.test(path)) reports.push(path.split("/").at(-1)!);
      return fetch(new Request(`${srv.url}${path}`, request));
    } });
    try {
      await runRunner(["--url", `http://127.0.0.1:${proxy.port}`, "--token", token, "--once", "--backend", "host", "--unsafe-host", "--data", join(srv.tmp, "runner")]);
    } finally { await proxy.stop(true); }
    expect(reports.length).toBeGreaterThan(1);
    expect(reports.at(-1)).toBe("complete");

    const job = listJobs(srv.ctx.db, run.id)[0]!;
    expect(job.status).toBe("completed");
    expect(job.conclusion).toBe("success");
    const log = readLogs(srv.ctx.db, job.id).map((l) => l.line).join("\n");
    // The workspace really is the commit, and the secret never reaches the log in the clear.
    expect(log).toContain("hello from the-checkout");
    expect(log).toContain("secret is ***");
    expect(log).not.toContain("super-secret-value");
    expect(JSON.parse(job.steps_json)[0]).toMatchObject({ id: "one", conclusion: "success", outputs: { value: "42" } });
  }, 60_000);
});
