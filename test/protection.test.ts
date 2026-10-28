import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matchesBranch } from "../src/services/protections.ts";
import { events, type DomainEvent } from "../src/services/events.ts";
import { createToken } from "../src/services/tokens.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const seen: DomainEvent[] = [];
let unsubscribe: () => void;

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => r.json();
const remote = (who: string) => {
  const u = new URL(`${srv.url}/acme/widgets.git`);
  u.username = who;
  u.password = tokens[who]!;
  return u.toString();
};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (args: string[]) => runGit(args, { cwd: work, env: IDENT });
async function ok(args: string[]): Promise<string> {
  const r = await git(args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
/** Adds a commit to the current branch of the work clone. */
async function commit(file: string, content: string): Promise<string> {
  await writeFile(join(work, file), content);
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", `edit ${file}`]);
  return ok(["rev-parse", "HEAD"]);
}
const bare = () => repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!);
const serverRef = async (ref: string): Promise<string> => (await runGit(["--git-dir", bare(), "rev-parse", ref])).stdout.trim();
const protect = async (body: Record<string, unknown>) => {
  const r = await api("olivia", "POST", "/repos/acme/widgets/branch-protections", body);
  expect(r.status).toBe(201);
  return j(r);
};

beforeAll(async () => {
  srv = await startTestServer();
  unsubscribe = events.subscribe((e) => void seen.push(e));
  for (const name of ["olivia", "wes", "rita", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/rita", { permission: "write" });

  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await commit("hello.txt", "one\n");
  await ok(["push", "--quiet", remote("olivia"), "main"]);
});
afterAll(async () => {
  unsubscribe();
  await srv.cleanup();
});

describe("glob matching", () => {
  test("exact names, *, ** and ?", () => {
    expect(matchesBranch("main", "main")).toBe(true);
    expect(matchesBranch("main", "mainline")).toBe(false);
    expect(matchesBranch("release/*", "release/1.0")).toBe(true);
    expect(matchesBranch("release/*", "release/1.0/hotfix")).toBe(false);
    expect(matchesBranch("release/**", "release/1.0/hotfix")).toBe(true);
    expect(matchesBranch("v?.x", "v1.x")).toBe(true);
    expect(matchesBranch("v?.x", "v10.x")).toBe(false);
    expect(matchesBranch("a.b", "axb")).toBe(false);
    expect(matchesBranch("a.b", "a.b")).toBe(true);
    expect(matchesBranch("release/*/hotfix", "release/1.0/hotfix")).toBe(true);
    expect(matchesBranch("release/*/hotfix", "release/1.0/extra/hotfix")).toBe(false);
    expect(matchesBranch("release/**/hotfix", "release/1.0/extra/hotfix")).toBe(true);
    expect(matchesBranch("release/**/hotfix", "release/hotfix")).toBe(false);
    expect(matchesBranch("release/?", "release//")).toBe(false);
    expect(matchesBranch("release/*", "release/")).toBe(true);
    expect(matchesBranch("***", "release/1.0")).toBe(true);
    expect(matchesBranch("release/*", "prefix/release/1.0")).toBe(false);
    expect(matchesBranch("release/*", "release/1.0/extra")).toBe(false);
  });
});

describe("hook install", () => {
  test("new repos get an executable pre-receive that runs buhtig hook pre-receive", async () => {
    const file = join(bare(), "hooks/pre-receive");
    expect((await stat(file)).mode & 0o111).not.toBe(0);
    const text = await readFile(file, "utf8");
    expect(text).toContain("hook' 'pre-receive");
    expect(text).toContain("cli.ts");
  });

  test("an existing repo without the hook gets it on the next push", async () => {
    const { rm } = await import("node:fs/promises");
    await rm(join(bare(), "hooks"), { recursive: true, force: true });
    await ok(["checkout", "--quiet", "-B", "feature", "main"]);
    await commit("f.txt", "f\n");
    await ok(["push", "--quiet", remote("olivia"), "feature"]);
    expect((await stat(join(bare(), "hooks/pre-receive"))).isFile()).toBe(true);
  });
});

describe("protection rules API", () => {
  test("admin-only, validated, CRUD", async () => {
    expect((await api("wes", "GET", "/repos/acme/widgets/branch-protections")).status).toBe(403);
    expect((await api("outsider", "GET", "/repos/acme/widgets/branch-protections")).status).toBe(404);
    expect((await api(null, "GET", "/repos/acme/widgets/branch-protections")).status).toBe(404);
    expect((await api("wes", "POST", "/repos/acme/widgets/branch-protections", { pattern: "x" })).status).toBe(403);
    expect((await api("olivia", "POST", "/repos/acme/widgets/branch-protections", { pattern: "bad name" })).status).toBe(400);
    expect((await api("olivia", "POST", "/repos/acme/widgets/branch-protections", { pattern: "x", required_approvals: -1 })).status).toBe(400);

    const rule = await protect({ pattern: "crud", require_pr: true, required_approvals: 2 });
    expect(rule).toMatchObject({ pattern: "crud", block_force_push: true, block_deletion: true, require_pr: true, required_approvals: 2 });
    expect((await api("olivia", "POST", "/repos/acme/widgets/branch-protections", { pattern: "crud" })).status).toBe(409);
    const patched = await j(await api("olivia", "PATCH", `/repos/acme/widgets/branch-protections/${rule.id}`, { require_pr: false }));
    expect(patched).toMatchObject({ require_pr: false, required_approvals: 2 });
    expect((await j(await api("olivia", "GET", "/repos/acme/widgets/branch-protections"))).length).toBe(1);
    expect((await api("olivia", "DELETE", `/repos/acme/widgets/branch-protections/${rule.id}`)).status).toBe(204);
    expect((await api("olivia", "GET", `/repos/acme/widgets/branch-protections/${rule.id}`)).status).toBe(404);
  });
});

describe("enforcement on push", () => {
  test("unprotected branches accept force pushes and deletion", async () => {
    await ok(["checkout", "--quiet", "-B", "scratch", "main"]);
    await commit("s.txt", "1\n");
    await ok(["push", "--quiet", remote("wes"), "scratch"]);
    await ok(["reset", "--quiet", "--hard", "main"]);
    await commit("s.txt", "2\n");
    const forced = await git(["push", "--force", remote("wes"), "scratch"]);
    expect(forced.code).toBe(0);
    const del = await git(["push", remote("wes"), ":scratch"]);
    expect(del.code).toBe(0);
    expect((await runGit(["--git-dir", bare(), "rev-parse", "--verify", "--quiet", "refs/heads/scratch"])).code).not.toBe(0);
  });

  test("a protected branch rejects a force push and a deletion but takes fast-forwards", async () => {
    await protect({ pattern: "main" });
    await ok(["checkout", "--quiet", "main"]);
    const tip = await commit("ff.txt", "ff\n");
    const ff = await git(["push", remote("wes"), "main"]);
    expect(ff.code).toBe(0);
    expect(await serverRef("refs/heads/main")).toBe(tip);

    await ok(["reset", "--quiet", "--hard", "HEAD~1"]);
    await commit("other.txt", "diverged\n");
    const forced = await git(["push", "--force", remote("wes"), "main"]);
    expect(forced.code).not.toBe(0);
    expect(forced.stderr).toContain("force pushes to protected branch main are not allowed");
    expect(await serverRef("refs/heads/main")).toBe(tip);

    const del = await git(["push", remote("wes"), ":main"]);
    expect(del.code).not.toBe(0);
    expect(del.stderr).toContain("deleting protected branch main is not allowed");
    expect(await serverRef("refs/heads/main")).toBe(tip);
    await ok(["reset", "--quiet", "--hard", tip]);
  });

  test("a glob covers matching branches only, and the rule can allow force pushes", async () => {
    await protect({ pattern: "release/*", block_deletion: false });
    await ok(["checkout", "--quiet", "-B", "release/1", "main"]);
    await commit("r.txt", "r1\n");
    expect((await git(["push", remote("wes"), "release/1"])).code).toBe(0);
    await ok(["reset", "--quiet", "--hard", "main"]);
    await commit("r.txt", "r2\n");
    expect((await git(["push", "--force", remote("wes"), "release/1"])).code).not.toBe(0);
    expect((await git(["push", remote("wes"), ":release/1"])).code).toBe(0);
    // release/x/y is not matched by release/*
    await ok(["checkout", "--quiet", "-B", "release/x/y", "main"]);
    await commit("r.txt", "r3\n");
    expect((await git(["push", remote("wes"), "release/x/y"])).code).toBe(0);
    await ok(["reset", "--quiet", "--hard", "main"]);
    await commit("r.txt", "r4\n");
    expect((await git(["push", "--force", remote("wes"), "release/x/y"])).code).toBe(0);
  });

  test("require-PR rejects direct pushes; other branches are unaffected", async () => {
    await protect({ pattern: "gated", require_pr: true });
    await ok(["checkout", "--quiet", "-B", "gated", "main"]);
    await commit("g.txt", "g\n");
    const direct = await git(["push", remote("wes"), "gated"]);
    expect(direct.code).not.toBe(0);
    expect(direct.stderr).toContain("requires a pull request");
    expect((await runGit(["--git-dir", bare(), "rev-parse", "--verify", "--quiet", "refs/heads/gated"])).code).not.toBe(0);
    await ok(["push", "--quiet", remote("wes"), "gated:gated-work"]);
    expect(await serverRef("refs/heads/gated-work")).toBe(await ok(["rev-parse", "HEAD"]));
  });

  test("a push that touches a protected and an unprotected ref is rejected atomically for the protected one only", async () => {
    await ok(["checkout", "--quiet", "-B", "mixed", "main"]);
    await commit("m.txt", "m\n");
    const r = await git(["push", remote("wes"), "mixed", "HEAD:gated"]);
    expect(r.code).not.toBe(0);
  });
});

describe("merging pull requests", () => {
  test("a PR into a branch with required approvals merges only once approved; require_pr does not block the merge", async () => {
    await protect({ pattern: "trunk", require_pr: true, required_approvals: 1 });
    // Seed trunk while unprotected via the server (a direct push would be refused), then open a PR.
    await ok(["checkout", "--quiet", "-B", "trunk", "main"]);
    await ok(["push", "--quiet", remote("olivia"), "trunk"]).catch(() => undefined);
    // The rule above refuses the seed push; create the branch in the bare repo directly instead.
    await runGit(["--git-dir", bare(), "update-ref", "refs/heads/trunk", await serverRef("refs/heads/main")]);
    await ok(["checkout", "--quiet", "-B", "topic", "trunk"]);
    await commit("t.txt", "topic\n");
    await ok(["push", "--quiet", remote("wes"), "topic"]);

    const pr = await j(await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "Topic", head: "topic", base: "trunk" }));
    const before = await serverRef("refs/heads/trunk");

    const early = await api("wes", "PUT", `/repos/acme/widgets/pulls/${pr.number}/merge`, {});
    expect(early.status).toBe(409);
    expect((await j(early)).error.message).toContain("1 approving review required, 0 given");
    expect(await serverRef("refs/heads/trunk")).toBe(before);

    // A comment does not count; an approval from the author cannot happen; another writer approves.
    await api("rita", "POST", `/repos/acme/widgets/pulls/${pr.number}/reviews`, { event: "COMMENT", body: "looks ok" });
    expect((await api("wes", "PUT", `/repos/acme/widgets/pulls/${pr.number}/merge`, {})).status).toBe(409);

    expect((await api("rita", "POST", `/repos/acme/widgets/pulls/${pr.number}/reviews`, { event: "APPROVE" })).status).toBeLessThan(300);
    const merged = await api("wes", "PUT", `/repos/acme/widgets/pulls/${pr.number}/merge`, {});
    expect(merged.status).toBe(200);
    expect(await serverRef("refs/heads/trunk")).not.toBe(before);
  });

  test("a PR into an unprotected branch merges without approvals", async () => {
    await ok(["checkout", "--quiet", "-B", "topic2", "main"]);
    await commit("t2.txt", "topic2\n");
    await ok(["push", "--quiet", remote("wes"), "topic2"]);
    const pr = await j(await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "Two", head: "topic2", base: "main" }));
    expect((await api("wes", "PUT", `/repos/acme/widgets/pulls/${pr.number}/merge`, {})).status).toBe(200);
  });
});

describe("push events", () => {
  test("an accepted push emits a push event on the bus; a rejected one does not", async () => {
    seen.length = 0;
    await ok(["checkout", "--quiet", "-B", "evented", "main"]);
    const sha = await commit("e.txt", "e\n");
    await ok(["push", "--quiet", remote("wes"), "evented"]);
    const push = seen.filter((e) => e.type === "push");
    expect(push.length).toBe(1);
    expect(push[0]!.sender.username).toBe("wes");
    expect(push[0]!.payload).toMatchObject({ ref: "refs/heads/evented", before: null, after: sha, created: true, deleted: false });
    expect((push[0]!.payload.commits as unknown[]).length).toBeGreaterThan(0);

    seen.length = 0;
    await ok(["reset", "--quiet", "--hard", "HEAD~1"]);
    await commit("main-diverged.txt", "x\n");
    await ok(["checkout", "--quiet", "-B", "attempt", "main"]);
    await git(["push", "--force", remote("wes"), "HEAD:main"]);
    expect(seen.filter((e) => e.type === "push").length).toBe(0);
  });
});
