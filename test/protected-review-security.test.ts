import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { codeownersGate } from "../src/services/codeowners.ts";
import { countApprovals, type PullRequest, type Review } from "../src/services/pulls.ts";
import { getRepo, type Repo } from "../src/services/repos.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser, getUserByUsername, setBanned } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
const owner = "mergeowner";
const author = "mergeauthor";
const reviewer = "MergeReviewer";
const other = "OtherReviewer";
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test" };

async function api(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  expect(response.status).toBe(status);
  return response.json() as Promise<T>;
}

async function git(args: string[], cwd: string): Promise<string> {
  const result = await runGit(args, { cwd, env: IDENT });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function remote(name: string, repoOwner = owner): string {
  const url = new URL(`${srv.url}/${repoOwner}/${name}.git`);
  url.username = repoOwner;
  url.password = tokens[repoOwner]!;
  return url.toString();
}

interface Fixture {
  name: string;
  work: string;
  path: string;
  repo: Repo;
}

async function commit(f: Fixture, file: string, content: string): Promise<string> {
  await mkdir(dirname(join(f.work, file)), { recursive: true });
  await writeFile(join(f.work, file), content);
  await git(["add", "."], f.work);
  await git(["commit", "--quiet", "-m", `edit ${file}`], f.work);
  return git(["rev-parse", "HEAD"], f.work);
}

async function fixture(name: string, owners?: string): Promise<Fixture> {
  expect((await api(owner, "POST", "/user/repos", { name, visibility: "public" })).status).toBe(201);
  const path = `/repos/${owner}/${name}`;
  for (const user of [author, reviewer, other]) {
    expect((await api(owner, "PUT", `${path}/collaborators/${user}`, { permission: "write" })).status).toBe(200);
  }
  const repo = getRepo(srv.ctx.db, owner, name)!;
  const f = { name, path, repo, work: join(srv.tmp, name) };
  await mkdir(f.work);
  await git(["init", "--quiet", "--initial-branch=main"], f.work);
  await commit(f, "hello.txt", "base\n");
  if (owners) await commit(f, ".github/CODEOWNERS", owners);
  await git(["push", "--quiet", remote(name), "main"], f.work);
  return f;
}

async function openPull(f: Fixture, base = "main", fork = false): Promise<PullRequest> {
  await git(["checkout", "--quiet", "-b", "feature", base], f.work);
  await commit(f, "change.txt", "first\n");
  await git(["push", "--quiet", remote(f.name, fork ? author : owner), "feature"], f.work);
  return json<PullRequest>(await api(author, "POST", `${f.path}/pulls`, { title: "Protected change", head: fork ? `${author}:feature` : "feature", base }), 201);
}

async function approve(f: Fixture, number: number, who = reviewer): Promise<Review> {
  return json<Review>(await api(who, "POST", `${f.path}/pulls/${number}/reviews`, { event: "APPROVE" }), 201);
}

async function protect(f: Fixture, base = "main", approvals = 1, codeowners = false): Promise<number> {
  const rule = await json<{ id: number }>(await api(owner, "POST", `${f.path}/branch-protections`, { pattern: base, required_approvals: approvals, require_codeowners: codeowners }), 201);
  return rule.id;
}

async function blocked(f: Fixture, number: number, message: string): Promise<void> {
  const response = await api(owner, "PUT", `${f.path}/pulls/${number}/merge`, {});
  const body = await json<{ error: { message: string } }>(response, 409);
  expect(body.error.message).toContain(message);
}

beforeAll(async () => {
  srv = await startTestServer();
  for (const username of [owner, author, reviewer, other]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username, email: `${username}@example.test`, password: `password-${username}` });
    tokens[username] = createToken(srv.ctx.db, user.id, { name: "test" }).token;
  }
});

afterAll(async () => {
  // Default-branch pushes queue a code reindex after a one-second debounce.
  await Bun.sleep(1500);
  await srv.cleanup();
});

test("same-repository head changes expire approvals in PR reads and protected merges", async () => {
  const f = await fixture("stale-same-repo");
  await protect(f);
  const pr = await openPull(f);
  expect((await approve(f, pr.number)).commit_sha).toBe(pr.head.sha);
  expect((await api(reviewer, "POST", `${f.path}/pulls/${pr.number}/reviews`, { event: "COMMENT", body: "still approved" })).status).toBe(201);
  const next = await commit(f, "change.txt", "second\n");
  await git(["push", "--quiet", remote(f.name), "feature"], f.work);

  const listed = await json<PullRequest[]>(await api(owner, "GET", `${f.path}/pulls`));
  expect(listed[0]).toMatchObject({ head: { sha: next }, approvals: 0 });
  expect(await json<PullRequest>(await api(owner, "GET", `${f.path}/pulls/${pr.number}`))).toMatchObject({ approvals: 0 });
  expect(countApprovals(srv.ctx.db, f.repo, pr.number)).toBe(0);
  await blocked(f, pr.number, "1 approving review required, 0 given");

  expect((await approve(f, pr.number)).commit_sha).toBe(next);
  expect((await api(owner, "PUT", `${f.path}/pulls/${pr.number}/merge`, {})).status).toBe(200);
});

test("fork head changes expire approvals and immediate reviews bind to the current fork head", async () => {
  const f = await fixture("stale-fork", `* @${reviewer}\n`);
  await protect(f, "main", 1, true);
  expect((await api(author, "POST", `${f.path}/forks`)).status).toBe(202);
  const pr = await openPull(f, "main", true);
  await approve(f, pr.number);
  const next = await commit(f, "change.txt", "second\n");
  await git(["push", "--quiet", remote(f.name, author), "feature"], f.work);
  const listed = await json<PullRequest[]>(await api(owner, "GET", `${f.path}/pulls`));
  expect(listed[0]).toMatchObject({ head: { sha: next, repo: `${author}/${f.name}` }, approvals: 0 });
  await blocked(f, pr.number, "1 approving review required, 0 given");

  const newest = await commit(f, "change.txt", "third\n");
  await git(["push", "--quiet", remote(f.name, author), "feature"], f.work);
  expect((await approve(f, pr.number)).commit_sha).toBe(newest);
  expect((await api(owner, "PUT", `${f.path}/pulls/${pr.number}/merge`, {})).status).toBe(200);
});

test("a review immediately after a fork push records the new commit without a prior PR read", async () => {
  const f = await fixture("review-current-fork");
  expect((await api(author, "POST", `${f.path}/forks`)).status).toBe(202);
  const pr = await openPull(f, "main", true);
  const next = await commit(f, "change.txt", "second\n");
  await git(["push", "--quiet", remote(f.name, author), "feature"], f.work);
  expect((await approve(f, pr.number)).commit_sha).toBe(next);
});

test.each(["read", "revoked", "banned", "deleted"] as const)("%s reviewers cannot satisfy approval counts or CODEOWNERS", async (change) => {
  const f = await fixture(`reviewer-${change}`, `* @${reviewer} @${other}\n`);
  const rule = await protect(f, "main", 1, true);
  const pr = await openPull(f);
  let who = reviewer;
  if (change === "deleted") {
    who = "RemovedReviewer";
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: who, email: "removed@example.test", password: "password-removed" });
    tokens[who] = createToken(srv.ctx.db, user.id, { name: "test" }).token;
    expect((await api(owner, "PUT", `${f.path}/collaborators/${who}`, { permission: "write" })).status).toBe(200);
  }
  await approve(f, pr.number, who);
  const user = getUserByUsername(srv.ctx.db, who)!;
  try {
    if (change === "read") expect((await api(owner, "PUT", `${f.path}/collaborators/${who}`, { permission: "read" })).status).toBe(200);
    if (change === "revoked") expect((await api(owner, "DELETE", `${f.path}/collaborators/${who}`)).status).toBe(204);
    if (change === "banned") setBanned(srv.ctx.db, user, true);
    if (change === "deleted") srv.ctx.db.query("DELETE FROM user WHERE id = ?").run(user.id);

    expect(await json<PullRequest>(await api(owner, "GET", `${f.path}/pulls/${pr.number}`))).toMatchObject({ approvals: 0 });
    expect((await json<PullRequest[]>(await api(owner, "GET", `${f.path}/pulls`)))[0]?.approvals).toBe(0);
    expect(countApprovals(srv.ctx.db, f.repo, pr.number)).toBe(0);
    await blocked(f, pr.number, "1 approving review required, 0 given");
    expect((await api(owner, "PATCH", `${f.path}/branch-protections/${rule}`, { required_approvals: 0 })).status).toBe(200);
    await blocked(f, pr.number, "code owners approval required");
    await approve(f, pr.number, other);
    expect((await api(owner, "PUT", `${f.path}/pulls/${pr.number}/merge`, {})).status).toBe(200);
  } finally {
    if (change === "banned") setBanned(srv.ctx.db, user, false);
  }
});

test("nondefault base CODEOWNERS applies when the default branch has no owners file", async () => {
  const f = await fixture("release-owners");
  await git(["checkout", "--quiet", "-b", "release"], f.work);
  await commit(f, ".github/CODEOWNERS", `* @${reviewer}\n`);
  await git(["push", "--quiet", remote(f.name), "release"], f.work);
  await protect(f, "release", 0, true);
  const pr = await openPull(f, "release");
  await blocked(f, pr.number, "code owners approval required");
  await approve(f, pr.number);
  expect((await api(owner, "PUT", `${f.path}/pulls/${pr.number}/merge`, {})).status).toBe(200);
});

test("CODEOWNERS uses the captured base commit after the default branch moves", async () => {
  const f = await fixture("captured-owners", `* @${reviewer}\n`);
  const pr = await openPull(f);
  await git(["checkout", "--quiet", "main"], f.work);
  await commit(f, ".github/CODEOWNERS", `* @${other}\n`);
  await git(["push", "--quiet", remote(f.name), "main"], f.work);

  expect(await codeownersGate(srv.ctx.db, srv.dataDir, f.repo, pr.base.sha, pr.head.sha, new Set([other]))).not.toBeNull();
  expect(await codeownersGate(srv.ctx.db, srv.dataDir, f.repo, pr.base.sha, pr.head.sha, new Set([reviewer]))).toBeNull();
});

test("CODEOWNERS matches reviewer usernames case-insensitively", async () => {
  const f = await fixture("owner-case", `* @${reviewer}\n`);
  const pr = await openPull(f);
  expect(await codeownersGate(srv.ctx.db, srv.dataDir, f.repo, pr.base.sha, pr.head.sha, new Set([reviewer.toLowerCase()]))).toBeNull();
});

test("requested changes retain their standing after a head change and permission revocation", async () => {
  const f = await fixture("standing-change-request");
  const pr = await openPull(f);
  expect((await api(reviewer, "POST", `${f.path}/pulls/${pr.number}/reviews`, { event: "REQUEST_CHANGES", body: "please fix" })).status).toBe(201);
  await commit(f, "change.txt", "second\n");
  await git(["push", "--quiet", remote(f.name), "feature"], f.work);
  expect((await api(owner, "DELETE", `${f.path}/collaborators/${reviewer}`)).status).toBe(204);
  expect(await json<PullRequest>(await api(owner, "GET", `${f.path}/pulls/${pr.number}`))).toMatchObject({ approvals: 0, changes_requested: 1 });
});
