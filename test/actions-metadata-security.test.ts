import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchRepoAtRef, resolveAction } from "../src/actions/actions.ts";
import { createRepo, repoDir } from "../src/services/repos.ts";
import { createUser, type User } from "../src/services/users.ts";
import { listJobs, recordRun } from "../src/services/runs.ts";
import { gitOk } from "../src/git/exec.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const ACTION = "runs:\n  using: node20\n  main: index.js\n";
const CALLED = "on: workflow_call\njobs:\n  leaf:\n    runs-on: linux\n    steps: [{run: echo safe}]\n";
let srv: TestServer;
let user: User;
let sequence = 0;
const ident = { GIT_AUTHOR_NAME: "Metadata test", GIT_AUTHOR_EMAIL: "metadata@example.test", GIT_COMMITTER_NAME: "Metadata test", GIT_COMMITTER_EMAIL: "metadata@example.test" };

async function commit(dir: string, files: Record<string, string>) {
  await mkdir(dir, { recursive: true });
  await gitOk(["init", "--quiet", "--initial-branch=main"], { cwd: dir });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  await gitOk(["add", "."], { cwd: dir });
  await gitOk(["commit", "--quiet", "-m", "metadata fixture"], { cwd: dir, env: ident });
  return gitOk(["rev-parse", "HEAD"], { cwd: dir });
}

async function remote(files: Record<string, string>) {
  const staging = join(srv.tmp, `remote-${sequence++}`);
  const sha = await commit(staging, { ...files, "fixture-id.txt": String(sequence) });
  const root = join(srv.dataDir, "actions-cache", "fixture", "workflows", sha);
  await mkdir(join(root, ".."), { recursive: true });
  await rename(staging, root);
  return { sha, root };
}

async function plan(uses: string, files: Record<string, string> = {}) {
  const name = `caller-${sequence++}`;
  const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name: user.username }, { name });
  const work = join(srv.tmp, name);
  const sha = await commit(work, { ".github/workflows/ci.yml": `on: push\njobs:\n  call:\n    uses: ${uses}\n`, ...files });
  await gitOk(["fetch", "--quiet", work, `${sha}:refs/heads/main`], { cwd: repoDir(srv.dataDir, repo) });
  const runs = await recordRun(srv.ctx, { repo, event: "push", ref: "refs/heads/main", sha, actorId: user.id });
  return listJobs(srv.ctx.db, runs[0]!.run.id);
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "metadata", email: "metadata@example.test", password: "metadata-password" });
});
afterAll(async () => { await srv.cleanup(); });

test("remote reusable traversal is rejected before reading host metadata", async () => {
  const cached = await remote({ ".github/workflows/build.yml": CALLED });
  const marker = "SYNTHETIC_OUTSIDE_METADATA";
  await writeFile(join(srv.dataDir, ".env"), `${marker}: invalid-workflow\n`);
  const jobs = await plan(`fixture/workflows/../../../../.env@${cached.sha}`);
  expect(jobs[0]!.conclusion).toBe("failure");
  expect(jobs[0]!.error).not.toContain(marker);
  expect(jobs[0]!.error).toMatch(/unsupported|invalid|escape/i);
});

test("remote reusable workflows use pinned Git blobs rather than modified checkout files", async () => {
  const cached = await remote({ ".github/workflows/build.yml": CALLED });
  const outside = join(srv.tmp, "outside-workflow.yml");
  await writeFile(outside, "SYNTHETIC_CHECKOUT_ESCAPE: invalid-workflow\n");
  await rm(join(cached.root, ".github/workflows/build.yml"));
  await symlink(outside, join(cached.root, ".github/workflows/build.yml"));
  const jobs = await plan(`fixture/workflows/.github/workflows/build.yml@${cached.sha}`);
  expect(jobs.map((job) => job.job_key)).toEqual(["call / leaf"]);
  expect(jobs[0]!.workflow_content?.trim()).toBe(CALLED.trim());
});

test("local reusable workflows can nest through committed files", async () => {
  const jobs = await plan("./.github/workflows/outer.yml", {
    ".github/workflows/outer.yml": "on: workflow_call\njobs:\n  inner:\n    uses: ./.github/workflows/inner.yml\n",
    ".github/workflows/inner.yml": CALLED,
  });
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.workflow_content?.trim()).toBe(CALLED.trim());
});

test("remote reusable workflows can call another pinned remote workflow", async () => {
  const inner = await remote({ ".github/workflows/inner.yml": CALLED });
  const outer = await remote({ ".github/workflows/outer.yml": `on: workflow_call\njobs:\n  inner:\n    uses: fixture/workflows/.github/workflows/inner.yml@${inner.sha}\n` });
  const jobs = await plan(`fixture/workflows/.github/workflows/outer.yml@${outer.sha}`);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.workflow_content?.trim()).toBe(CALLED.trim());
});

test("remote fetch validates owner and repo before using cache paths", async () => {
  const sha = "a".repeat(40);
  const opts = { workspace: srv.tmp, cacheDir: join(srv.tmp, "fetch-cache") };
  for (const [owner, repo] of [["..", "outside"], ["fixture", ".."]]) {
    await mkdir(join(opts.cacheDir, owner!, repo!, sha, ".git"), { recursive: true });
    await expect(fetchRepoAtRef(owner!, repo!, sha, opts)).rejects.toThrow(/invalid|unsupported/i);
  }
});

test("invalid remote refs are rejected before network resolution", async () => {
  let requests = 0;
  const registry = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { requests++; return new Response("missing", { status: 404 }); } });
  try {
    for (const ref of ["../main", "--upload-pack=other", "/absolute", "refs//heads/main"]) {
      await expect(fetchRepoAtRef("fixture", "repo", ref, { workspace: srv.tmp, cacheDir: join(srv.tmp, "invalid-ref-cache"), registry: registry.url.toString() })).rejects.toThrow(/invalid/i);
    }
    expect(requests).toBe(0);
  } finally { await registry.stop(true); }
});

test("committed workflow symlinks are rejected as metadata", async () => {
  const staging = join(srv.tmp, `symlink-remote-${sequence++}`);
  await commit(staging, { ".github/workflows/target.yml": CALLED });
  await symlink("target.yml", join(staging, ".github/workflows/link.yml"));
  await gitOk(["add", "."], { cwd: staging });
  await gitOk(["commit", "--quiet", "-m", "symlink fixture"], { cwd: staging, env: ident });
  const sha = await gitOk(["rev-parse", "HEAD"], { cwd: staging });
  const root = join(srv.dataDir, "actions-cache", "fixture", "workflows", sha);
  await rename(staging, root);
  const jobs = await plan(`fixture/workflows/.github/workflows/link.yml@${sha}`);
  expect(jobs[0]!.conclusion).toBe("failure");
  expect(jobs[0]!.error).toContain("not a regular file");
});

test("local actions reject sibling-prefix escapes and metadata symlinks", async () => {
  const workspace = join(srv.tmp, "workspace");
  const sibling = `${workspace}-outside`;
  await mkdir(workspace);
  await mkdir(sibling);
  await writeFile(join(sibling, "action.yml"), ACTION);
  const opts = { workspace, cacheDir: join(srv.tmp, "action-cache") };
  await expect(resolveAction("../workspace-outside", opts)).rejects.toThrow(/escape/i);
  await symlink(sibling, join(workspace, "linked-dir"));
  await expect(resolveAction("./linked-dir", opts)).rejects.toThrow(/symlink|symbolic|escape|ELOOP/i);
  await mkdir(join(workspace, "linked-file"));
  await symlink(join(sibling, "action.yml"), join(workspace, "linked-file/action.yml"));
  await expect(resolveAction("./linked-file", opts)).rejects.toThrow(/symlink|symbolic|escape|ELOOP/i);
  await mkdir(join(workspace, "nested/action"), { recursive: true });
  await writeFile(join(workspace, "nested/action/action.yml"), ACTION);
  expect((await resolveAction("./nested/action", opts)).runs.using).toBe("node20");
});

test("action metadata is bounded before YAML parsing", async () => {
  const workspace = join(srv.tmp, "large-action");
  await mkdir(workspace);
  await writeFile(join(workspace, "action.yml"), ACTION + `#${"x".repeat(1024 * 1024)}\n`);
  await expect(resolveAction("./", { workspace, cacheDir: join(srv.tmp, "action-cache") })).rejects.toThrow(/limit|large|bytes/i);
});

test("fetched nested actions work while checkout metadata symlinks are rejected", async () => {
  const cached = await remote({ "tools/build/action.yml": ACTION });
  const opts = { workspace: srv.tmp, cacheDir: join(srv.dataDir, "actions-cache") };
  expect((await resolveAction(`fixture/workflows/tools/build@${cached.sha}`, opts)).runs.using).toBe("node20");
  const outside = join(srv.tmp, "synthetic-outside-action.yml");
  await writeFile(outside, ACTION);
  await rm(join(cached.root, "tools/build/action.yml"));
  await symlink(outside, join(cached.root, "tools/build/action.yml"));
  await expect(resolveAction(`fixture/workflows/tools/build@${cached.sha}`, opts)).rejects.toThrow(/symlink/);
});
