import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appendLogs, listJobs, listRuns } from "../src/services/runs.ts";
import { createToken } from "../src/services/tokens.ts";
import { createArtifact, finalizeArtifact, finalizeCache, reserveCache } from "../src/services/artifacts.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

const CI = `name: CI
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo building
`;

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const json = async (res: Response) => res.json() as Promise<any>;

async function push(files: Record<string, string>): Promise<void> {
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
}

async function waitForRuns(n: number) {
  const end = Date.now() + 8000;
  for (;;) {
    const runs = listRuns(srv.ctx.db, 1);
    if (runs.length >= n) return runs;
    if (Date.now() > end) throw new Error(`timed out waiting for ${n} runs`);
    await Bun.sleep(20);
  }
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  for (const name of ["olivia", "wes", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: `password-${name}` });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await runGit(["init", "--quiet", "--initial-branch=main"], { cwd: work });
  await push({ ".github/workflows/ci.yml": CI });
  await waitForRuns(1);
});
afterAll(async () => {
  await srv.cleanup();
});

describe("runs, jobs and logs", () => {
  test("the workflow list reads the default branch and carries the last run", async () => {
    const body = await json(await api("wes", "GET", "/repos/acme/widgets/actions/workflows"));
    expect(body.workflows).toHaveLength(1);
    expect(body.workflows[0]).toMatchObject({ name: "CI", path: ".github/workflows/ci.yml", state: "active" });
    expect(body.workflows[0].last_run).toMatchObject({ run_number: 1, status: "queued", event: "push" });
  });

  test("runs list, filter and read, in GitHub's shape", async () => {
    const list = await json(await api("wes", "GET", "/repos/acme/widgets/actions/runs"));
    expect(list.total_count).toBe(1);
    const run = list.workflow_runs[0];
    expect(run).toMatchObject({ name: "CI", event: "push", head_branch: "main", status: "queued", repository: "acme/widgets" });
    expect(run.actor.username).toBe("olivia");

    expect((await json(await api("wes", "GET", "/repos/acme/widgets/actions/runs?branch=nope"))).workflow_runs).toHaveLength(0);
    expect((await json(await api("wes", "GET", "/repos/acme/widgets/actions/runs?event=push"))).workflow_runs).toHaveLength(1);
    expect((await json(await api("wes", "GET", `/repos/acme/widgets/actions/runs/${run.id}`))).id).toBe(run.id);
    expect((await api("wes", "GET", "/repos/acme/widgets/actions/runs/999999")).status).toBe(404);
    expect((await api("outsider", "GET", "/repos/acme/widgets/actions/runs")).status).toBe(404);
  });

  test("a job's log comes back as text, or as the lines the UI has not shown", async () => {
    const run = listRuns(srv.ctx.db, 1)[0]!;
    const job = listJobs(srv.ctx.db, run.id)[0]!;
    appendLogs(srv.ctx.db, job.id, [{ line: "first" }, { line: "second" }, { line: "third", stream: "stderr" }]);

    const text = await (await api("wes", "GET", `/repos/acme/widgets/actions/jobs/${job.id}/logs`)).text();
    expect(text).toBe("first\nsecond\nthird");

    const tail = await json(await api("wes", "GET", `/repos/acme/widgets/actions/jobs/${job.id}/logs?format=json&after=1`));
    expect(tail.lines.map((l: { line: string }) => l.line)).toEqual(["third"]);
    expect(tail.next).toBe(2);

    const jobs = await json(await api("wes", "GET", `/repos/acme/widgets/actions/runs/${run.id}/jobs`));
    expect(jobs.jobs[0]).toMatchObject({ name: "build", status: "queued", labels: ["ubuntu-latest"] });
  });

  test("re-run makes a new attempt and cancel resolves the queued jobs", async () => {
    const run = listRuns(srv.ctx.db, 1)[0]!;
    const rerun = await api("wes", "POST", `/repos/acme/widgets/actions/runs/${run.id}/rerun`);
    expect(rerun.status).toBe(201);
    const fresh = await json(rerun);
    expect(fresh).toMatchObject({ run_number: run.run_number, run_attempt: 2, status: "queued" });

    const cancelled = await json(await api("wes", "POST", `/repos/acme/widgets/actions/runs/${fresh.id}/cancel`));
    expect(cancelled).toMatchObject({ status: "completed", conclusion: "cancelled" });
    expect((await api("outsider", "POST", `/repos/acme/widgets/actions/runs/${run.id}/cancel`)).status).toBe(404);
  });
});

describe("secrets, variables and runners", () => {
  test("secrets are admin-only, write-only, and listed by name", async () => {
    expect((await api("wes", "GET", "/repos/acme/widgets/actions/secrets")).status).toBe(403);
    expect((await api("wes", "PUT", "/repos/acme/widgets/actions/secrets/API_KEY", { value: "x" })).status).toBe(403);

    expect((await api("olivia", "PUT", "/repos/acme/widgets/actions/secrets/API_KEY", { value: "s3cret" })).status).toBe(201);
    const listed = await api("olivia", "GET", "/repos/acme/widgets/actions/secrets");
    const text = await listed.text();
    expect(text).not.toContain("s3cret");
    expect(JSON.parse(text).secrets.map((s: { name: string }) => s.name)).toEqual(["API_KEY"]);

    expect((await api("olivia", "PUT", "/repos/acme/widgets/actions/secrets/GITHUB_TOKEN", { value: "x" })).status).toBe(400);
    expect((await api("olivia", "DELETE", "/repos/acme/widgets/actions/secrets/API_KEY")).status).toBe(204);
    expect((await api("olivia", "DELETE", "/repos/acme/widgets/actions/secrets/API_KEY")).status).toBe(404);
  });

  test("variables read back, at repo and org scope", async () => {
    expect((await api("olivia", "PUT", "/repos/acme/widgets/actions/variables/REGION", { value: "eu" })).status).toBe(201);
    expect((await api("olivia", "PUT", "/orgs/acme/actions/variables/TIER", { value: "free" })).status).toBe(201);
    expect((await json(await api("olivia", "GET", "/repos/acme/widgets/actions/variables"))).variables[0]).toMatchObject({ name: "REGION", value: "eu" });
    expect((await json(await api("olivia", "GET", "/orgs/acme/actions/variables"))).variables[0]).toMatchObject({ name: "TIER", value: "free" });
    expect((await api("wes", "GET", "/orgs/acme/actions/variables")).status).toBe(403);
  });

  test("a registration token is admin-only, and a wider scope needs an instance admin", async () => {
    expect((await api("wes", "POST", "/repos/acme/widgets/actions/runners/registration-token", {})).status).toBe(403);
    const created = await api("olivia", "POST", "/repos/acme/widgets/actions/runners/registration-token", {});
    expect(created.status).toBe(201);
    const body = await json(created);
    expect(body.token).toMatch(/^bhrt_/);
    expect(Date.parse(body.expires_at)).toBeGreaterThan(Date.now());

    // Registering with it yields a runner the repo can then see.
    const registered = await srv.fetch("/api/v1/runners/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ registration_token: body.token, name: "shed", labels: ["linux"] }),
    });
    expect(registered.status).toBe(201);
    // One-shot: the same token cannot register a second runner.
    const again = await srv.fetch("/api/v1/runners/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ registration_token: body.token, name: "twice" }),
    });
    expect(again.status).toBe(400);

    const runners = await json(await api("olivia", "GET", "/repos/acme/widgets/actions/runners"));
    expect(runners.runners.map((r: { name: string; labels: string[] }) => r.name)).toContain("shed");
    expect(runners.runners[0].labels).toContain("self-hosted");
    expect((await api("olivia", "POST", "/repos/acme/widgets/actions/runners/registration-token", { scope: "instance" })).status).toBe(403);
  });
});

describe("artifacts and caches through the repo API", () => {
  test("listed, downloadable and deletable by the people who can see the repo", async () => {
    const run = listRuns(srv.ctx.db, 1)[0]!;
    const artifact = await createArtifact(srv.ctx.db, srv.dataDir, { runId: run.id, repoId: 1, name: "dist" });
    await writeFile(artifact.path, "zip-bytes");
    await finalizeArtifact(srv.ctx.db, artifact);
    const cache = await reserveCache(srv.ctx.db, srv.dataDir, { repoId: 1, scope: "refs/heads/main", key: "deps", version: "v1", reservation: "fixture" });
    await writeFile(cache.path, "zip-bytes");
    await finalizeCache(srv.ctx.db, cache);

    const artifacts = await json(await api("wes", "GET", "/repos/acme/widgets/actions/artifacts"));
    expect(artifacts.artifacts[0]).toMatchObject({ name: "dist", size_in_bytes: 9 });
    const id = artifacts.artifacts[0].id;
    const zip = await api("wes", "GET", `/repos/acme/widgets/actions/artifacts/${id}/zip`);
    expect(zip.headers.get("content-disposition")).toContain("dist.zip");
    expect(await zip.text()).toBe("zip-bytes");

    const caches = await json(await api("wes", "GET", "/repos/acme/widgets/actions/caches"));
    expect(caches.actions_caches[0]).toMatchObject({ key: "deps", ref: "refs/heads/main" });

    expect((await api("outsider", "GET", `/repos/acme/widgets/actions/artifacts/${id}`)).status).toBe(404);
    expect((await api("wes", "DELETE", `/repos/acme/widgets/actions/artifacts/${id}`)).status).toBe(204);
    expect((await api("wes", "GET", `/repos/acme/widgets/actions/artifacts/${id}`)).status).toBe(404);
    expect(await Bun.file(artifact.path).exists()).toBe(false);
    expect(await Bun.file(cache.path).exists()).toBe(true);
  });
});
