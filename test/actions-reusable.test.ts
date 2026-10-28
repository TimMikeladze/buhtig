import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { composeSecrets, expandWorkflow, MAX_CALL_DEPTH } from "../src/actions/reusable.ts";
import { parseWorkflowFile } from "../src/actions/workflows.ts";
import type { Contexts } from "../src/actions/expr.ts";
import { createRegistrationToken } from "../src/services/runners.ts";
import { cancelRun, getRun, listJobs, listRuns } from "../src/services/runs.ts";
import { repoScope, setSecret } from "../src/services/secrets.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

const CALLER = `name: Caller
on: push
jobs:
  lint:
    runs-on: [self-hosted, linux]
    steps:
      - run: echo lint
  build:
    needs: [lint]
    uses: ./.github/workflows/build.yml
    with:
      env: prod
    secrets:
      TOKEN: \${{ secrets.NPM_TOKEN }}
  after:
    needs: [build]
    runs-on: [self-hosted, linux]
    steps:
      - run: echo "url is \${{ needs.build.outputs.url }}"
`;

const CALLED = `name: Build
on:
  workflow_call:
    inputs:
      env: { type: string, required: true }
      tag: { type: string, default: latest }
    secrets:
      TOKEN: { required: true }
    outputs:
      url: { value: "\${{ jobs.pack.outputs.url }}" }
jobs:
  pack:
    runs-on: [self-hosted, linux]
    outputs:
      url: \${{ steps.p.outputs.url }}
    steps:
      - id: p
        run: echo "url=https://example.invalid/\${{ inputs.env }}-\${{ inputs.tag }}" >> "$GITHUB_OUTPUT"
`;

const contexts = (): Contexts => ({ github: { event_name: "push", ref: "refs/heads/main" }, vars: {}, secrets: {}, needs: {}, inputs: {} });

describe("expanding a reusable workflow", () => {
  test("keys, needs, inputs and secret names — and never a secret value", async () => {
    const caller = await parseWorkflowFile(".github/workflows/ci.yml", CALLER);
    const result = await expandWorkflow({ content: CALLER, path: ".github/workflows/ci.yml", model: caller.model!, contexts: contexts() }, async () => ({
      path: ".github/workflows/build.yml",
      content: CALLED,
    }));
    expect(result.errors).toEqual([]);
    expect(result.jobs.map((job) => job.key)).toEqual(["lint", "after", "build / pack"]);

    const pack = result.jobs.find((job) => job.key === "build / pack")!;
    // The called job waits for what the *calling* job waited for, and reports under its group.
    expect(pack.needs).toEqual(["lint"]);
    expect(pack.parentKey).toBe("build");
    expect(pack.execJobKey).toBe("pack");
    expect(pack.inputs).toEqual({ env: "prod", tag: "latest" });
    // The row records which secret to pass, never the secret itself.
    expect(pack.secrets).toEqual({ TOKEN: "NPM_TOKEN" });
    expect(JSON.stringify(result.jobs)).not.toContain("npm-");
    // A job that needs the calling job waits for the whole group.
    expect(result.jobs.find((job) => job.key === "after")!.needs).toEqual(["build"]);
  });

  test("a missing input, an undeclared one and a bad choice are plan-time errors", async () => {
    const caller = `on: push
jobs:
  call:
    uses: ./other.yml
    with:
      count: sideways
      nope: 1
`;
    const called = `on:
  workflow_call:
    inputs:
      count: { type: number }
      needed: { type: string, required: true }
jobs:
  a:
    runs-on: x
    steps: [{run: echo}]
`;
    const parsed = await parseWorkflowFile("ci.yml", caller);
    const result = await expandWorkflow({ content: caller, path: "ci.yml", model: parsed.model!, contexts: contexts() }, async () => ({ path: "other.yml", content: called }));
    const joined = result.errors.join(" | ");
    expect(joined).toContain('input "needed" is required');
    expect(joined).toContain('input "nope" is not declared');
    expect(joined).toContain('input "count" must be a number');
    expect(result.jobs).toEqual([]);
  });

  test("a workflow without `on: workflow_call`, and nesting past the limit, are refused", async () => {
    const caller = "on: push\njobs:\n  call:\n    uses: ./other.yml\n";
    const parsed = await parseWorkflowFile("ci.yml", caller);
    const notCallable = await expandWorkflow({ content: caller, path: "ci.yml", model: parsed.model!, contexts: contexts() }, async () => ({
      path: "other.yml",
      content: "on: push\njobs:\n  a:\n    runs-on: x\n    steps: [{run: echo}]\n",
    }));
    expect(notCallable.errors.join()).toContain("does not declare `on: workflow_call`");

    // A workflow that calls itself: each level is expanded until the limit says stop.
    const recursive = "on:\n  push:\n  workflow_call:\njobs:\n  call:\n    uses: ./loop.yml\n";
    const loop = await parseWorkflowFile("loop.yml", recursive);
    const nested = await expandWorkflow({ content: recursive, path: "loop.yml", model: loop.model!, contexts: contexts() }, async () => ({
      path: "loop.yml",
      content: recursive,
    }));
    expect(nested.errors.join()).toContain(`nested at most ${MAX_CALL_DEPTH} deep`);
  });

  test("secrets compose down a chain rather than widening", () => {
    expect(composeSecrets(null, "inherit")).toBeNull();
    expect(composeSecrets({ A: "REPO_A" }, "inherit")).toEqual({ A: "REPO_A" });
    // The inner workflow asks for B from its caller's A, which came from the repo's REPO_A.
    expect(composeSecrets({ A: "REPO_A" }, { B: "A" })).toEqual({ B: "REPO_A" });
    // Asking for something the caller was never given yields nothing at all.
    expect(composeSecrets({ A: "REPO_A" }, { B: "OTHER" })).toEqual({});
    expect(composeSecrets({ A: "REPO_A" }, {})).toEqual({});
  });
});

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const json = async (res: Response) => res.json() as Promise<any>;

/**
 * Pushes a commit whose `.github/workflows` holds exactly `files`: every test then sees only its
 * own workflows, the way a repo with one CI file does.
 */
async function push(files: Record<string, string>): Promise<string> {
  if (Object.keys(files).some((path) => path.startsWith(".github/workflows/"))) {
    await runGit(["rm", "-r", "-q", "--ignore-unmatch", ".github/workflows"], { cwd: work });
  }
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

async function waitForRuns(count: number, path?: string) {
  const end = Date.now() + 8000;
  for (;;) {
    const runs = listRuns(srv.ctx.db, 1, path ? { workflowPath: path } : {});
    if (runs.length >= count) return runs;
    if (Date.now() > end) throw new Error(`timed out waiting for ${count} runs`);
    await Bun.sleep(20);
  }
}

async function runnerToken(name: string): Promise<string> {
  const { token } = createRegistrationToken(srv.ctx.db, { type: "instance" });
  const res = await srv.fetch("/api/v1/runners/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ registration_token: token, name, labels: ["linux"] }),
  });
  return ((await res.json()) as { token: string }).token;
}

const jobTokens = new Map<number, string>();
async function acquire(token: string): Promise<any> {
  const res = await srv.fetch("/api/v1/runners/jobs/acquire", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ wait_ms: 2000 }),
  });
  if (res.status === 204) return null;
  const assignment = await res.json() as any;
  jobTokens.set(assignment.job.id, assignment.token);
  return assignment;
}

/** Cancels whatever is still queued from an earlier test, so each one starts against an empty queue. */
function drain(): void {
  for (const run of listRuns(srv.ctx.db, 1, {}, 100)) {
    if (run.status !== "completed") cancelRun(srv.ctx.db, run.id);
  }
  srv.ctx.db.query("UPDATE workflow_jobs SET status = 'completed', conclusion = COALESCE(conclusion, 'cancelled') WHERE status <> 'completed'").run();
}

async function complete(token: string, jobId: number, body: unknown): Promise<void> {
  await srv.fetch(`/api/v1/runners/jobs/${jobId}/complete`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-buhtig-job-token": jobTokens.get(jobId)! },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  for (const name of ["olivia", "wes"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: `password-${name}` });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await runGit(["init", "--quiet", "--initial-branch=main"], { cwd: work });
});
afterAll(async () => {
  await srv.cleanup();
});

describe("a reusable workflow, end to end", () => {
  test("the call becomes jobs of the run, with its own inputs, its own secrets and its declared outputs", async () => {
    drain();
    setSecret(srv.ctx.db, repoScope({ id: 1 }), "NPM_TOKEN", "the-npm-token");
    setSecret(srv.ctx.db, repoScope({ id: 1 }), "OTHER", "not-for-the-call");
    await push({ ".github/workflows/ci.yml": CALLER, ".github/workflows/build.yml": CALLED });
    const run = (await waitForRuns(1))[0]!;

    const jobs = listJobs(srv.ctx.db, run.id);
    expect(jobs.map((job) => job.job_key)).toEqual(["lint", "after", "build / pack"]);
    expect(jobs.find((job) => job.job_key === "build / pack")!.name).toBe("build / pack");
    // No secret value is ever written to the queue.
    expect(JSON.stringify(jobs)).not.toContain("the-npm-token");

    const runner = await runnerToken("reuse");
    const lint = await acquire(runner);
    expect(lint.job.leg_id).toBe("lint");
    await complete(runner, lint.job.id, { conclusion: "success" });

    const pack = await acquire(runner);
    expect(pack.job.leg_id).toBe("build / pack");
    // It runs the called workflow's source, and the job as *that* file names it.
    expect(pack.workflow_content).toContain("workflow_call");
    expect(pack.job.exec).toEqual({ job_key: "pack", leg_id: "pack" });
    expect(pack.workflow_path).toBe(".github/workflows/build.yml");
    expect(pack.contexts.inputs).toEqual({ env: "prod", tag: "latest" });
    // Only the secret the caller passed, under the name the called workflow asked for.
    expect(pack.contexts.secrets.TOKEN).toBe("the-npm-token");
    expect(pack.contexts.secrets.NPM_TOKEN).toBeUndefined();
    expect(pack.contexts.secrets.OTHER).toBeUndefined();
    await complete(runner, pack.job.id, { conclusion: "success", outputs: { url: "https://example.invalid/prod-latest" } });

    // `needs.build.outputs` is what the call declared, not a merge of its internals.
    const after = await acquire(runner);
    expect(after.job.leg_id).toBe("after");
    expect(after.contexts.needs.build).toMatchObject({ result: "success", outputs: { url: "https://example.invalid/prod-latest" } });
    await complete(runner, after.job.id, { conclusion: "success" });
    expect(getRun(srv.ctx.db, run.id)).toMatchObject({ status: "completed", conclusion: "success" });
  }, 30_000);

  test("a call to a workflow that is not in the commit fails the run with a readable reason", async () => {
    drain();
    await push({ ".github/workflows/missing.yml": "on: push\njobs:\n  call:\n    uses: ./.github/workflows/nope.yml\n" });
    const [run] = await waitForRuns(1, ".github/workflows/missing.yml");
    expect(run).toMatchObject({ status: "completed", conclusion: "failure" });
    expect(listJobs(srv.ctx.db, run!.id)[0]!.error).toContain("nope.yml is not in this commit");
  }, 30_000);
});

describe("concurrency groups", () => {
  const GROUP = `name: Deploy
on: push
concurrency:
  group: deploy-\${{ github.ref }}
jobs:
  ship:
    runs-on: [self-hosted, linux]
    steps:
      - run: echo shipping
`;
  const CANCELLING = GROUP.replace("group: deploy-", "cancel-in-progress: true\n  group: cancel-").replace("name: Deploy", "name: Cancelling");

  test("a second run waits for the first, and a third replaces the one that was waiting", async () => {
    drain();
    await push({ ".github/workflows/deploy.yml": GROUP });
    const first = (await waitForRuns(1, ".github/workflows/deploy.yml"))[0]!;
    const runner = await runnerToken("group-a");
    const shipping = await acquire(runner);
    expect(shipping.job.leg_id).toBe("ship");

    await push({ "second.txt": "2\n" });
    await waitForRuns(2, ".github/workflows/deploy.yml");
    // The second run is queued, and nothing of it is handed out while the first is still going.
    const idle = await runnerToken("group-b");
    expect(await acquire(idle)).toBeNull();

    await push({ "third.txt": "3\n" });
    const runs = await waitForRuns(3, ".github/workflows/deploy.yml");
    const [third, second] = runs;
    expect(getRun(srv.ctx.db, second!.id)).toMatchObject({ status: "completed", conclusion: "cancelled" });
    expect(listJobs(srv.ctx.db, second!.id)[0]!.error).toContain("superseded by run");
    expect(getRun(srv.ctx.db, third!.id)!.status).toBe("queued");

    // Once the first finishes, the newest one is free to go.
    await complete(runner, shipping.job.id, { conclusion: "success" });
    expect(getRun(srv.ctx.db, first.id)!.status).toBe("completed");
    const next = await acquire(idle);
    expect(next.job.run_id).toBe(third!.id);
    await complete(idle, next.job.id, { conclusion: "success" });
  }, 40_000);

  test("cancel-in-progress stops the run that is already going", async () => {
    drain();
    await push({ ".github/workflows/cancelling.yml": CANCELLING });
    const first = (await waitForRuns(1, ".github/workflows/cancelling.yml"))[0]!;
    const runner = await runnerToken("cancel-a");
    const taken = await acquire(runner);
    expect(taken.job.run_id).toBe(first.id);

    await push({ "again.txt": "1\n" });
    const runs = await waitForRuns(2, ".github/workflows/cancelling.yml");

    // Cancelling a job that is already running is a message, not a state change: the runner holding
    // it is told to stop at its next heartbeat, and the run resolves when it reports back.
    const beat = await srv.fetch(`/api/v1/runners/jobs/${taken.job.id}/lease`, { method: "POST", headers: { authorization: `Bearer ${runner}`, "x-buhtig-job-token": taken.token } });
    expect(((await beat.json()) as { cancelled: boolean }).cancelled).toBe(true);
    await complete(runner, taken.job.id, { conclusion: "cancelled" });
    expect(getRun(srv.ctx.db, first.id)).toMatchObject({ status: "completed", conclusion: "cancelled" });

    // With the group free, the newer run is handed out.
    const next = await acquire(runner);
    expect(next.job.run_id).toBe(runs[0]!.id);
    await complete(runner, next.job.id, { conclusion: "success" });
  }, 40_000);

  test("a job-level group keeps two runs' jobs from overlapping", async () => {
    const JOB_GROUP = `name: Job group
on: push
jobs:
  one:
    runs-on: [self-hosted, linux]
    concurrency: shared-hardware
    steps:
      - run: echo one
`;
    drain();
    await push({ ".github/workflows/jobgroup.yml": JOB_GROUP });
    const first = (await waitForRuns(1, ".github/workflows/jobgroup.yml"))[0]!;
    const a = await runnerToken("job-a");
    const held = await acquire(a);
    expect(held.job.run_id).toBe(first.id);

    await push({ "more.txt": "1\n" });
    await waitForRuns(2, ".github/workflows/jobgroup.yml");
    const b = await runnerToken("job-b");
    expect(await acquire(b)).toBeNull();

    await complete(a, held.job.id, { conclusion: "success" });
    const next = await acquire(b);
    expect(next.job.leg_id).toBe("one");
    await complete(b, next.job.id, { conclusion: "success" });
  }, 40_000);
});

describe("workflow_dispatch", () => {
  const DISPATCH = `name: Manual
on:
  workflow_dispatch:
    inputs:
      target:
        type: choice
        options: [staging, prod]
        default: staging
      dry_run:
        type: boolean
        default: true
jobs:
  go:
    runs-on: [self-hosted, linux]
    steps:
      - run: echo "\${{ inputs.target }} dry=\${{ inputs.dry_run }}"
`;

const PUSH_ONLY = `name: On push only
on: push
jobs:
  build:
    runs-on: [self-hosted, linux]
    steps:
      - run: echo build
`;

  test("the workflow listing carries the form, and a dispatch records a run with its inputs", async () => {
    drain();
    await push({ ".github/workflows/manual.yml": DISPATCH, ".github/workflows/pushonly.yml": PUSH_ONLY });
    // A push does not start it: the workflow only declares workflow_dispatch.
    await Bun.sleep(200);
    expect(listRuns(srv.ctx.db, 1, { workflowPath: ".github/workflows/manual.yml" })).toHaveLength(0);

    const workflows = await json(await api("olivia", "GET", "/repos/acme/widgets/actions/workflows"));
    const manual = workflows.workflows.find((w: { path: string }) => w.path === ".github/workflows/manual.yml");
    expect(manual.dispatch.target).toMatchObject({ type: "choice", options: ["staging", "prod"], default: "staging" });
    // A workflow without the trigger has no form at all.
    expect(workflows.workflows.find((w: { path: string }) => w.path === ".github/workflows/pushonly.yml").dispatch).toBeNull();

    // The push-triggered run of the other workflow is out of the way, so the next job handed out
    // is unambiguously the dispatched one.
    drain();
    const started = await api("olivia", "POST", "/repos/acme/widgets/actions/workflows/manual.yml/dispatches", {
      ref: "main",
      inputs: { target: "prod" },
    });
    expect(started.status).toBe(201);
    const run = await json(started);
    expect(run).toMatchObject({ event: "workflow_dispatch", status: "queued", head_branch: "main" });

    const runner = await runnerToken("dispatch");
    const job = await acquire(runner);
    expect(job.job.run_id).toBe(run.id);
    // Defaults fill what the form left out, and a boolean input is a boolean.
    expect(job.contexts.inputs).toEqual({ target: "prod", dry_run: true });
    await complete(runner, job.job.id, { conclusion: "success" });
  }, 30_000);

  test("bad inputs, an unknown ref, a workflow without the trigger, and read-only callers are refused", async () => {
    const path = "/repos/acme/widgets/actions/workflows/manual.yml/dispatches";
    expect((await api("olivia", "POST", path, { ref: "main", inputs: { target: "sideways" } })).status).toBe(400);
    expect((await api("olivia", "POST", path, { ref: "no-such-branch" })).status).toBe(404);
    expect((await api("olivia", "POST", "/repos/acme/widgets/actions/workflows/pushonly.yml/dispatches", { ref: "main" })).status).toBe(400);
    expect((await api("olivia", "POST", "/repos/acme/widgets/actions/workflows/nope.yml/dispatches", { ref: "main" })).status).toBe(404);
    expect((await api("wes", "POST", path, { ref: "main" })).status).toBe(404);
  }, 30_000);
});
