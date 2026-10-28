import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { diffFiles } from "../src/git/browse.ts";
import { codeownersGate } from "../src/services/codeowners.ts";
import type { PullRequest, Review } from "../src/services/pulls.ts";
import { getRepo, repoDir, type Repo } from "../src/services/repos.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
const owner = "renameowner";
const writer = "renamewriter";
const sourceOwner = "SourceOwner";
const destinationOwner = "DestinationOwner";
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test" };

interface Fixture {
  name: string;
  work: string;
  path: string;
  repo: Repo;
  base: string;
}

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

function remote(name: string): string {
  const url = new URL(`${srv.url}/${owner}/${name}.git`);
  url.username = owner;
  url.password = tokens[owner]!;
  return url.toString();
}

async function fixture(name: string, rules: string, files: Record<string, string> = {}): Promise<Fixture> {
  expect((await api(owner, "POST", "/user/repos", { name, visibility: "private" })).status).toBe(201);
  const path = `/repos/${owner}/${name}`;
  for (const user of [writer, sourceOwner, destinationOwner]) {
    expect((await api(owner, "PUT", `${path}/collaborators/${user}`, { permission: "write" })).status).toBe(200);
  }
  const repo = getRepo(srv.ctx.db, owner, name)!;
  const work = join(srv.tmp, name);
  await mkdir(work);
  await git(["init", "--quiet", "--initial-branch=main"], work);
  for (const [file, content] of Object.entries({ ...files, ".github/CODEOWNERS": rules })) {
    await mkdir(dirname(join(work, file)), { recursive: true });
    await writeFile(join(work, file), content);
  }
  await git(["add", "."], work);
  await git(["commit", "--quiet", "-m", "base"], work);
  const base = await git(["rev-parse", "HEAD"], work);
  await git(["push", "--quiet", remote(name), "main"], work);
  await git(["checkout", "--quiet", "-b", "feature"], work);
  return { name, work, path, repo, base };
}

async function publish(f: Fixture): Promise<string> {
  await git(["add", "-A"], f.work);
  await git(["commit", "--quiet", "-m", "change"], f.work);
  await git(["push", "--quiet", remote(f.name), "feature"], f.work);
  return git(["rev-parse", "HEAD"], f.work);
}

async function gate(f: Fixture, head: string, approvers: string[]): Promise<string | null> {
  return codeownersGate(srv.ctx.db, srv.dataDir, f.repo, f.base, head, new Set(approvers));
}

beforeAll(async () => {
  srv = await startTestServer();
  for (const username of [owner, writer, sourceOwner, destinationOwner]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username, email: `${username}@example.test`, password: `password-${username}` });
    tokens[username] = createToken(srv.ctx.db, user.id, { name: "test" }).token;
  }
});

afterAll(async () => {
  // Default-branch pushes queue a code reindex after a one-second debounce.
  await Bun.sleep(1500);
  await srv.cleanup();
});

test.each<{ name: string; from: string; to: string; rules: string; files: Record<string, string> }>([
  { name: "protected-file-rename", from: "owned.txt", to: "unowned.txt", rules: `/owned.txt @${sourceOwner}\n`, files: { "owned.txt": "protected\n" } },
  { name: "self-protected-codeowners-rename", from: ".github/CODEOWNERS", to: ".github/archived-owners", rules: `/.github/CODEOWNERS @${sourceOwner}\n`, files: {} },
])("$name requires its source owner before a repository writer can merge", async ({ name, from, to, rules, files }) => {
  const f = await fixture(name, rules, files);
  expect((await api(owner, "POST", `${f.path}/branch-protections`, { pattern: "main", required_approvals: 0, require_codeowners: true })).status).toBe(201);
  await git(["mv", from, to], f.work);
  const head = await publish(f);
  expect(await diffFiles(repoDir(srv.dataDir, f.repo), f.base, head)).toMatchObject([{ status: "renamed", filename: to, previous_filename: from }]);
  const pr = await json<PullRequest>(await api(writer, "POST", `${f.path}/pulls`, { title: "Rename owned file", head: "feature", base: "main" }), 201);
  expect(pr.approvals).toBe(0);

  const blocked = await json<{ error: { message: string } }>(await api(writer, "PUT", `${f.path}/pulls/${pr.number}/merge`, {}), 409);
  expect(blocked.error.message).toContain(`code owners approval required for ${from}`);
  expect(await json<PullRequest>(await api(writer, "GET", `${f.path}/pulls/${pr.number}`))).toMatchObject({ state: "open", merged: false, approvals: 0 });

  const review = await json<Review>(await api(sourceOwner, "POST", `${f.path}/pulls/${pr.number}/reviews`, { event: "APPROVE" }), 201);
  expect(review.commit_sha).toBe(head);
  expect((await api(writer, "PUT", `${f.path}/pulls/${pr.number}/merge`, {})).status).toBe(200);
});

test("a rename between distinct owner groups requires an approval from each group", async () => {
  const f = await fixture("distinct-rename-owners", `/old.txt @${sourceOwner}\n/new.txt @${destinationOwner}\n`, { "old.txt": "owned\n" });
  await git(["mv", "old.txt", "new.txt"], f.work);
  const head = await publish(f);

  expect(await gate(f, head, [])).not.toBeNull();
  expect(await gate(f, head, [sourceOwner])).toContain("new.txt");
  expect(await gate(f, head, [destinationOwner])).toContain("old.txt");
  expect(await gate(f, head, [sourceOwner, destinationOwner])).toBeNull();
});

test("one owner approval can satisfy both paths of a rename with the same owner", async () => {
  const f = await fixture("same-rename-owner", `*.txt @${sourceOwner}\n`, { "old.txt": "owned\n" });
  await git(["mv", "old.txt", "new.txt"], f.work);
  const head = await publish(f);

  expect(await gate(f, head, [])).not.toBeNull();
  expect(await gate(f, head, [sourceOwner.toLowerCase()])).toBeNull();
});

test.each(["modified", "removed"] as const)("%s owned files still require their owner approval", async (change) => {
  const f = await fixture(`ordinary-${change}-owners`, `/owned.txt @${sourceOwner}\n`, { "owned.txt": "owned\n" });
  if (change === "removed") await git(["rm", "owned.txt"], f.work);
  else await writeFile(join(f.work, "owned.txt"), "changed\n");
  const head = await publish(f);

  expect(await gate(f, head, [])).toContain("owned.txt");
  expect(await gate(f, head, [destinationOwner])).not.toBeNull();
  expect(await gate(f, head, [sourceOwner])).toBeNull();
});
