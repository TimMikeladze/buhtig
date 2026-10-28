import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { createRegistrationToken } from "../src/services/runners.ts";
import { getRun, getRunForRepo, listRuns, type RunRow } from "../src/services/runs.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
let repoId: number;
let runnerToken: string;
const tokens: Record<string, string> = {};
const assignments: Record<string, Assignment> = {};
const runs: Record<string, RunRow> = {};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
const CACHE_SERVICE = "github.actions.results.api.v1.CacheService";

interface Assignment {
  token: string;
  job: { id: number; name: string };
  run: { id: number; ref: string; sha: string; secrets_allowed: boolean };
  contexts: { github: { ref: string; ref_name: string; head_ref: string | null; base_ref: string | null }; secrets: Record<string, string> };
}

const WORKFLOW = `name: CI
on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
jobs:
  build:
    name: \${{ github.event_name }}:\${{ github.head_ref }}:\${{ github.base_ref }}
    if: github.event_name != 'pull_request' || (github.head_ref != github.base_ref && github.base_ref == 'main')
    runs-on: [self-hosted, linux]
    steps:
      - run: echo building
`;

async function api(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function ok(args: string[]): Promise<string> {
  const result = await runGit(args, { cwd: work, env: IDENT });
  if (result.code !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
  return result.stdout.trim();
}

async function push(owner: string, who: string, branch: string): Promise<string> {
  const url = new URL(`${srv.url}/${owner}/widgets.git`);
  url.username = who;
  url.password = tokens[who]!;
  await ok(["push", "--quiet", url.toString(), `HEAD:${branch}`]);
  return ok(["rev-parse", "HEAD"]);
}

async function waitForRun(event: string, sha: string): Promise<RunRow> {
  const deadline = Date.now() + 8000;
  for (;;) {
    const run = listRuns(srv.ctx.db, repoId).find((run) => run.event === event && run.sha === sha);
    if (run) return run;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${event} at ${sha}`);
    await Bun.sleep(20);
  }
}

async function cache(token: string, method: string, body: unknown): Promise<Record<string, any>> {
  const response = await srv.fetch(`/api/v1/actions-results/twirp/${CACHE_SERVICE}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method}: ${response.status} ${await response.text()}`);
  return response.json() as Promise<Record<string, any>>;
}

function legacyRun(source: RunRow, payload = source.event_payload, secretsAllowed = 1): number {
  const inserted = srv.ctx.db.query(`INSERT INTO workflow_runs
    (repo_id, workflow_path, workflow_name, workflow_content, event, event_action, event_payload, ref, head_branch, sha, actor_id, run_number, secrets_allowed)
    VALUES (?, ?, ?, ?, 'pull_request', 'opened', ?, 'refs/heads/main', 'main', ?, ?, 99, ?)`)
    .run(repoId, source.workflow_path, source.workflow_name, source.workflow_content, payload, source.sha, source.actor_id, secretsAllowed);
  const id = Number(inserted.lastInsertRowid);
  srv.ctx.db.query(`INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, labels_json)
    VALUES (?, 'build', 'build', 'legacy build', '["self-hosted","linux"]')`).run(id);
  return id;
}

async function acquire(): Promise<Assignment> {
  const response = await srv.fetch("/api/v1/runners/jobs/acquire", {
    method: "POST",
    headers: { authorization: `Bearer ${runnerToken}`, "content-type": "application/json" },
    body: JSON.stringify({ wait_ms: 0 }),
  });
  expect(response.status).toBe(200);
  return response.json() as Promise<Assignment>;
}

async function fetchPullRef(assignment: Assignment, target: string): Promise<string> {
  const url = new URL(`${srv.url}/acme/widgets.git`);
  url.username = "x-access-token";
  url.password = assignment.token;
  const fetched = await runGit(["fetch", "--quiet", "--no-tags", url.toString(), `+${assignment.run.ref}:${target}`], { cwd: work });
  expect(fetched).toMatchObject({ code: 0 });
  return ok(["rev-parse", target]);
}

beforeAll(async () => {
  srv = await startTestServer();
  srv.ctx.leases.stop();
  for (const username of ["maintainer", "contributor"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username, email: `${username}@example.com`, password: `password-${username}` });
    tokens[username] = createToken(srv.ctx.db, user.id, { name: "test" }).token;
  }
  expect((await api("maintainer", "POST", "/orgs", { name: "acme" })).status).toBe(201);
  expect((await api("maintainer", "POST", "/orgs/acme/repos", { name: "widgets", visibility: "public" })).status).toBe(201);
  repoId = getRepo(srv.ctx.db, "acme", "widgets")!.id;
  expect((await api("maintainer", "PUT", "/repos/acme/widgets/actions/secrets/REPO_KEY", { value: "repo-secret" })).status).toBe(201);
  expect((await api("maintainer", "PUT", "/orgs/acme/actions/secrets/ORG_KEY", { value: "org-secret" })).status).toBe(201);

  work = join(srv.tmp, "work");
  await mkdir(join(work, ".github/workflows"), { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(work, ".github/workflows/ci.yml"), WORKFLOW);
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "workflow"]);
  runs.push = await waitForRun("push", await push("acme", "maintainer", "main"));

  expect((await api("contributor", "POST", "/repos/acme/widgets/forks", {})).status).toBe(202);
  await ok(["checkout", "--quiet", "-b", "fork-change"]);
  await writeFile(join(work, "fork.txt"), "fork contribution\n");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "fork change"]);
  const forkSha = await push("contributor", "contributor", "fork-change");
  const forkPull = await api("maintainer", "POST", "/repos/acme/widgets/pulls", { title: "Fork contribution", head: "contributor:fork-change" });
  expect(forkPull.status).toBe(201);
  expect((await forkPull.json() as { number: number }).number).toBe(1);
  runs.fork = await waitForRun("pull_request", forkSha);

  await ok(["checkout", "--quiet", "-b", "trusted-change", "main"]);
  await writeFile(join(work, "trusted.txt"), "maintainer contribution\n");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "trusted change"]);
  const trustedSha = await push("acme", "maintainer", "trusted-change");
  const trustedPull = await api("maintainer", "POST", "/repos/acme/widgets/pulls", { title: "Same repository contribution", head: "trusted-change" });
  expect(trustedPull.status).toBe(201);
  expect((await trustedPull.json() as { number: number }).number).toBe(2);
  runs.trusted = await waitForRun("pull_request", trustedSha);

  const { token } = createRegistrationToken(srv.ctx.db, { type: "repo", id: String(repoId) });
  const registered = await srv.fetch("/api/v1/runners/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ registration_token: token, name: "security", labels: ["linux"] }),
  });
  expect(registered.status).toBe(201);
  runnerToken = (await registered.json() as { token: string }).token;
  for (const key of ["push", "fork", "trusted"]) {
    assignments[key] = await acquire();
    expect(assignments[key]!.run.id).toBe(runs[key]!.id);
  }
}, 30_000);

afterAll(async () => { await srv.cleanup(); });

describe("pull request workflow trust", () => {
  test("a maintainer opening a fork PR does not give it repository or organization secrets", () => {
    expect(assignments.fork!.contexts.secrets).toEqual({ GITHUB_TOKEN: assignments.fork!.token });
    expect(assignments.fork!.run.secrets_allowed).toBe(false);
    expect(runs.fork!.secrets_allowed).toBe(0);
  });

  test("fork PR cache writes stay in its pull ref and cannot be restored by a main push", async () => {
    const created = await cache(assignments.fork!.token, "CreateCacheEntry", { key: "fork-deps", version: "v1" });
    expect(created.ok).toBe(true);
    expect((await fetch(created.signed_upload_url, { method: "PUT", body: "fork-cache" })).status).toBe(201);
    await cache(assignments.fork!.token, "FinalizeCacheEntry", { key: "fork-deps", version: "v1" });
    const scope = srv.ctx.db.query<{ scope: string }, []>("SELECT scope FROM actions_caches WHERE key = 'fork-deps'").get();
    expect(scope?.scope).toBe("refs/pull/1/head");
    expect(await cache(assignments.fork!.token, "GetCacheEntryDownloadURL", { key: "fork-deps", version: "v1" })).toMatchObject({ ok: true, matched_key: "fork-deps" });
    expect(await cache(assignments.trusted!.token, "GetCacheEntryDownloadURL", { key: "fork-deps", version: "v1" })).toMatchObject({ ok: false });
    expect(await cache(assignments.push!.token, "GetCacheEntryDownloadURL", { key: "fork-deps", version: "v1" })).toMatchObject({ ok: false });
  });

  test("same-repository PRs keep secrets and source/base contexts while using their own pull ref", () => {
    const assignment = assignments.trusted!;
    expect(assignment.contexts.secrets).toMatchObject({ REPO_KEY: "repo-secret", ORG_KEY: "org-secret" });
    expect(assignment.run).toMatchObject({ ref: "refs/pull/2/head", secrets_allowed: true });
    expect(runs.trusted).toMatchObject({ ref: "refs/pull/2/head", head_branch: "trusted-change", secrets_allowed: 1 });
    expect(assignment.job.name).toBe("pull_request:trusted-change:main");
    expect(assignment.contexts.github).toMatchObject({ ref: "refs/pull/2/head", ref_name: "2/head", head_ref: "trusted-change", base_ref: "main" });
    expect(assignments.fork!.contexts.github).toMatchObject({ ref: "refs/pull/1/head", ref_name: "1/head", head_ref: "fork-change", base_ref: "main" });
  });

  test("a same-repository PR ref can be fetched over Git HTTP with its job token", async () => {
    expect(await fetchPullRef(assignments.trusted!, "refs/remotes/ci/new-pr")).toBe(assignments.trusted!.run.sha);
    expect(await fetchPullRef(assignments.fork!, "refs/remotes/ci/fork-pr")).toBe(assignments.fork!.run.sha);
  });

  test("reading a legacy same-repository PR recreates its missing head ref", async () => {
    const dir = repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!);
    expect((await runGit(["update-ref", "-d", "refs/pull/2/head"], { cwd: dir })).code).toBe(0);
    const response = await api("maintainer", "GET", "/repos/acme/widgets/pulls/2");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ head: { ref: "trusted-change", sha: assignments.trusted!.run.sha }, base: { ref: "main", sha: runs.push!.sha } });
    expect(await fetchPullRef(assignments.trusted!, "refs/remotes/ci/legacy-pr")).toBe(assignments.trusted!.run.sha);
  });

  test("trusted pushes keep branch refs, secrets and branch cache access", async () => {
    const assignment = assignments.push!;
    expect(assignment.contexts.secrets).toMatchObject({ REPO_KEY: "repo-secret", ORG_KEY: "org-secret" });
    expect(assignment.run).toMatchObject({ ref: "refs/heads/main", secrets_allowed: true });
    expect(runs.push).toMatchObject({ ref: "refs/heads/main", head_branch: "main", secrets_allowed: 1 });
    const created = await cache(assignment.token, "CreateCacheEntry", { key: "trusted-deps", version: "v1" });
    expect(created.ok).toBe(true);
    expect((await fetch(created.signed_upload_url, { method: "PUT", body: "trusted-cache" })).status).toBe(201);
    await cache(assignment.token, "FinalizeCacheEntry", { key: "trusted-deps", version: "v1" });
    expect(srv.ctx.db.query<{ scope: string }, []>("SELECT scope FROM actions_caches WHERE key = 'trusted-deps'").get()?.scope).toBe("refs/heads/main");
    expect(await cache(assignment.token, "GetCacheEntryDownloadURL", { key: "trusted-deps", version: "v1" })).toMatchObject({ ok: true, matched_key: "trusted-deps" });
    expect(await cache(assignments.fork!.token, "GetCacheEntryDownloadURL", { key: "trusted-deps", version: "v1" })).toMatchObject({ ok: true, matched_key: "trusted-deps" });
  });

  test("legacy queued fork runs are acquired without secrets and with an isolated cache ref", async () => {
    const id = legacyRun(runs.fork!);
    const assignment = await acquire();
    expect(assignment.run.id).toBe(id);
    expect(assignment.contexts.secrets).toEqual({ GITHUB_TOKEN: assignment.token });
    expect(assignment.run).toMatchObject({ ref: "refs/pull/1/head", secrets_allowed: false });
    expect(getRun(srv.ctx.db, id)).toMatchObject({ ref: "refs/pull/1/head", head_branch: "fork-change", secrets_allowed: 0 });
    expect(getRunForRepo(srv.ctx.db, repoId, id)).toMatchObject({ ref: "refs/pull/1/head", secrets_allowed: 0 });
    await cache(assignment.token, "CreateCacheEntry", { key: "legacy-queued", version: "v1" });
    expect(srv.ctx.db.query<{ scope: string }, []>("SELECT scope FROM actions_caches WHERE key = 'legacy-queued'").get()?.scope).toBe("refs/pull/1/head");
  });

  test("active legacy fork credentials cannot reserve caches under the base branch", async () => {
    srv.ctx.db.query("UPDATE workflow_runs SET ref = 'refs/heads/main', secrets_allowed = 1 WHERE id = ?").run(runs.fork!.id);
    await cache(assignments.fork!.token, "CreateCacheEntry", { key: "legacy-active", version: "v1" });
    expect(srv.ctx.db.query<{ scope: string }, []>("SELECT scope FROM actions_caches WHERE key = 'legacy-active'").get()?.scope).toBe("refs/pull/1/head");
  });

  test("rerunning a legacy fork run stores denied secrets and the pull cache ref", async () => {
    const id = legacyRun(runs.fork!);
    const response = await api("maintainer", "POST", `/repos/acme/widgets/actions/runs/${id}/rerun`);
    expect(response.status).toBe(201);
    const fresh = await response.json() as { id: number };
    expect((await api("maintainer", "POST", `/repos/acme/widgets/actions/runs/${id}/cancel`)).status).toBe(202);
    const assignment = await acquire();
    expect(assignment.run.id).toBe(fresh.id);
    expect(srv.ctx.db.query<RunRow, [number]>("SELECT * FROM workflow_runs WHERE id = ?").get(fresh.id)).toMatchObject({ ref: "refs/pull/1/head", head_branch: "fork-change", secrets_allowed: 0 });
    expect(assignment.contexts.secrets).toEqual({ GITHUB_TOKEN: assignment.token });
  });

  test.each(["denied", "missing-identity"])("legacy %s runs do not gain secrets", async (kind) => {
    const id = legacyRun(runs.trusted!, kind === "missing-identity" ? "{}" : runs.trusted!.event_payload, kind === "denied" ? 0 : 1);
    const assignment = await acquire();
    expect(assignment.run.id).toBe(id);
    expect(assignment.contexts.secrets).toEqual({ GITHUB_TOKEN: assignment.token });
    expect(assignment.run).toMatchObject({ ref: kind === "missing-identity" ? `refs/pull/run-${id}/head` : "refs/pull/2/head", secrets_allowed: false });
  });

  test("a captured fork identity stays untrusted if the current fork relation is absent", async () => {
    const fork = getRepo(srv.ctx.db, "contributor", "widgets")!;
    srv.ctx.db.query("UPDATE pulls SET head_repo_id = NULL WHERE head_repo_id = ?").run(fork.id);
    try {
      const id = legacyRun(runs.fork!);
      const assignment = await acquire();
      expect(assignment.run.id).toBe(id);
      expect(assignment.contexts.secrets).toEqual({ GITHUB_TOKEN: assignment.token });
      expect(assignment.run.secrets_allowed).toBe(false);
    } finally {
      srv.ctx.db.query("UPDATE pulls SET head_repo_id = ? WHERE issue_id = (SELECT id FROM issues WHERE repo_id = ? AND number = 1)").run(fork.id, repoId);
    }
  });

  test("same-repository pull refs follow source pushes while earlier approvals stop counting", async () => {
    expect((await api("maintainer", "PUT", "/repos/acme/widgets/collaborators/contributor", { permission: "write" })).status).toBe(200);
    expect((await api("contributor", "POST", "/repos/acme/widgets/pulls/2/reviews", { event: "APPROVE" })).status).toBe(201);
    expect(await (await api("maintainer", "GET", "/repos/acme/widgets/pulls/2")).json()).toMatchObject({ approvals: 1 });
    await writeFile(join(work, "trusted.txt"), "updated maintainer contribution\n");
    await ok(["add", "."]);
    await ok(["commit", "--quiet", "-m", "update same-repository PR"]);
    const sha = await push("acme", "maintainer", "trusted-change");
    expect(sha).not.toBe(assignments.trusted!.run.sha);
    const response = await api("maintainer", "GET", "/repos/acme/widgets/pulls/2");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ head: { ref: "trusted-change", sha }, base: { ref: "main", sha: runs.push!.sha }, approvals: 0 });
    expect(await fetchPullRef(assignments.trusted!, "refs/remotes/ci/updated-pr")).toBe(sha);
  });

  test("a missing closed PR ref is restored at its recorded head after the source branch moves", async () => {
    const response = await api("maintainer", "PATCH", "/repos/acme/widgets/pulls/2", { state: "closed" });
    expect(response.status).toBe(200);
    const closed = await response.json() as { head: { sha: string } };
    const dir = repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!);
    expect((await runGit(["update-ref", "-d", "refs/pull/2/head"], { cwd: dir })).code).toBe(0);
    await writeFile(join(work, "trusted.txt"), "change after closing the PR\n");
    await ok(["add", "."]);
    await ok(["commit", "--quiet", "-m", "change after closing PR"]);
    expect(await push("acme", "maintainer", "trusted-change")).not.toBe(closed.head.sha);
    expect(await (await api("maintainer", "GET", "/repos/acme/widgets/pulls/2")).json()).toMatchObject({ state: "closed", head: { sha: closed.head.sha } });
    expect(await fetchPullRef(assignments.trusted!, "refs/remotes/ci/closed-pr")).toBe(closed.head.sha);
  });
});
