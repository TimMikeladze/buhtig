import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listJobs, listRuns } from "../src/services/runs.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

const CI = `name: CI
on:
  push:
    branches: [main]
    paths-ignore: ["docs/**"]
jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [20, 22]
    steps:
      - run: echo building \${{ matrix.node }}
  package:
    needs: [build]
    runs-on: [self-hosted, linux]
    steps:
      - run: echo packaging
`;

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function commitAndPush(files: Record<string, string>, branch = "main"): Promise<string> {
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
  const pushed = await runGit(["push", "--quiet", url.toString(), `HEAD:${branch}`], { cwd: work, env: IDENT });
  if (pushed.code !== 0) throw new Error(pushed.stderr);
  return (await runGit(["rev-parse", "HEAD"], { cwd: work })).stdout.trim();
}

async function waitForRuns(count: number) {
  const end = Date.now() + 8000;
  for (;;) {
    const runs = listRuns(srv.ctx.db, 1);
    if (runs.length >= count) return runs;
    if (Date.now() > end) throw new Error(`timed out waiting for ${count} runs (have ${runs.length})`);
    await Bun.sleep(20);
  }
}

beforeAll(async () => {
  srv = await startTestServer();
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

describe("recording runs", () => {
  test("a push records a queued run with one job per matrix leg, in needs order", async () => {
    const sha = await commitAndPush({ ".github/workflows/ci.yml": CI, "README.md": "hi\n" });
    const [run] = await waitForRuns(1);
    expect(run).toMatchObject({
      workflow_path: ".github/workflows/ci.yml",
      workflow_name: "CI",
      event: "push",
      ref: "refs/heads/main",
      head_branch: "main",
      sha,
      status: "queued",
      run_number: 1,
      run_attempt: 1,
      secrets_allowed: 1,
    });
    // The run carries the source, so a later edit cannot change what a queued job does.
    expect(run!.workflow_content).toContain("packaging");

    const jobs = listJobs(srv.ctx.db, run!.id);
    expect(jobs.map((j) => j.leg_id)).toEqual(["build (20)", "build (22)", "package"]);
    expect(jobs.every((j) => j.status === "queued" && j.conclusion === null)).toBe(true);
    expect(JSON.parse(jobs[0]!.matrix_json)).toEqual({ node: 20 });
    expect(JSON.parse(jobs[2]!.labels_json)).toEqual(["self-hosted", "linux"]);
    expect(JSON.parse(jobs[2]!.needs_json)).toEqual(["build"]);
  });

  test("paths-ignore keeps a docs-only push from running anything, and run_number increments", async () => {
    await commitAndPush({ "docs/guide.md": "docs\n" });
    await commitAndPush({ "src.txt": "code\n" });
    const runs = await waitForRuns(2);
    expect(runs.length).toBe(2);
    expect(runs[0]!.run_number).toBe(2);
  });

  test("a workflow that cannot be planned is recorded as a visible failure", async () => {
    const broken = "name: Broken\non: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        x: ${{ fromJSON(nope.value) }}\n    steps:\n      - run: echo hi\n";
    await commitAndPush({ ".github/workflows/broken.yml": broken });
    const run = await (async () => {
      const end = Date.now() + 8000;
      for (;;) {
        const found = listRuns(srv.ctx.db, 1, { workflowPath: ".github/workflows/broken.yml" })[0];
        if (found) return found;
        if (Date.now() > end) throw new Error("timed out waiting for the broken run");
        await Bun.sleep(20);
      }
    })();
    expect(run).toMatchObject({ status: "completed", conclusion: "failure" });
    expect(listJobs(srv.ctx.db, run.id)[0]!.error).toContain("nope");
  });
});
