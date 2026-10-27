import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RefMovedError, updateRef } from "../src/git/merge.ts";
import { events, type DomainEvent } from "../src/services/events.ts";
import { onPush, type PushEvent } from "../src/services/pushes.ts";
import { createToken } from "../src/services/tokens.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};
const seen: DomainEvent[] = [];
const pushes: PushEvent[] = [];
let unsubscribe: () => void;
let stopPushes: () => void;
const bare = () => repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!);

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
async function ok(args: string[], cwd = work): Promise<string> {
  const r = await runGit(args, { cwd, env: IDENT });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
/** Commits `content` to `file` on a new branch off `from` in the work clone and pushes it. */
async function pushBranch(branch: string, file: string, content: string, from = "main"): Promise<string> {
  await ok(["checkout", "--quiet", "-B", branch, from]);
  await writeFile(join(work, file), content);
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", `${branch}: edit ${file}`]);
  await ok(["push", "--quiet", "--force", remote("olivia"), `${branch}:${branch}`]);
  return ok(["rev-parse", "HEAD"]);
}
const serverRef = async (ref: string): Promise<string> => (await runGit(["--git-dir", bare(), "rev-parse", ref])).stdout.trim();

beforeAll(async () => {
  srv = await startTestServer();
  unsubscribe = events.subscribe((e) => void seen.push(e));
  stopPushes = onPush((_c, e) => void pushes.push(e));
  for (const name of ["olivia", "wes", "rita", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/rita", { permission: "read" });

  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(work, "hello.txt"), "one\ntwo\nthree\n");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "first"]);
  await ok(["push", "--quiet", remote("olivia"), "main"]);
});
afterAll(async () => {
  unsubscribe();
  stopPushes();
  await srv.cleanup();
});

describe("open, review and merge", () => {
  test("open a pull request over pushed branches; numbers are shared with issues", async () => {
    await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "an issue" });
    const head = await pushBranch("feature-a", "a.txt", "a\n");
    const res = await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "Add a", body: "adds a.txt", head: "feature-a" });
    expect(res.status).toBe(201);
    const pr = await j(res);
    expect(pr).toMatchObject({
      number: 2,
      title: "Add a",
      state: "open",
      merged: false,
      user: { username: "wes" },
      head: { ref: "feature-a", sha: head },
      base: { ref: "main" },
      mergeable: true,
      mergeable_state: "clean",
      approvals: 0,
    });
    expect(seen.some((e) => e.type === "pull_request" && e.action === "opened")).toBe(true);
    // The issue list does not include it, the pulls list does.
    expect((await j(await api("olivia", "GET", "/repos/acme/widgets/issues"))).map((i: { number: number }) => i.number)).toEqual([1]);
    expect((await j(await api("olivia", "GET", "/repos/acme/widgets/pulls"))).map((p: { number: number }) => p.number)).toEqual([2]);
    // A plain issue number is not a pull request.
    expect((await api("olivia", "GET", "/repos/acme/widgets/pulls/1")).status).toBe(404);
  });

  test("validation and permissions on open", async () => {
    const post = (who: string | null, body: unknown) => api(who, "POST", "/repos/acme/widgets/pulls", body);
    expect((await post(null, { title: "x", head: "feature-a" })).status).toBe(404); // private repo: invisible
    expect((await post("rita", { title: "x", head: "feature-a" })).status).toBe(403);
    expect((await post("outsider", { title: "x", head: "feature-a" })).status).toBe(404);
    expect((await post("wes", { title: "x", head: "nope" })).status).toBe(400);
    expect((await post("wes", { title: "x", head: "main" })).status).toBe(400);
    expect((await post("wes", { title: "  ", head: "feature-a" })).status).toBe(400);
    expect((await post("wes", { title: "dup", head: "feature-a" })).status).toBe(409);
    expect((await api("outsider", "GET", "/repos/acme/widgets/pulls")).status).toBe(404);
  });

  test("files, commits and comments", async () => {
    const files = await j(await api("rita", "GET", "/repos/acme/widgets/pulls/2/files"));
    expect(files.map((f: { filename: string; status: string }) => [f.filename, f.status])).toEqual([["a.txt", "added"]]);
    const commits = await j(await api("rita", "GET", "/repos/acme/widgets/pulls/2/commits"));
    expect(commits).toHaveLength(1);
    expect(commits[0].message).toBe("feature-a: edit a.txt");
    const c = await api("rita", "POST", "/repos/acme/widgets/pulls/2/comments", { body: "looks fine" });
    expect(c.status).toBe(201);
    expect((await j(await api("rita", "GET", "/repos/acme/widgets/pulls/2/comments"))).map((x: { body: string }) => x.body)).toEqual(["looks fine"]);
    expect((await api("rita", "GET", "/repos/acme/widgets/pulls/1/comments")).status).toBe(404);
  });

  test("reviews: approve, request changes, comment", async () => {
    const review = (who: string, event: string, body?: string) => api(who, "POST", "/repos/acme/widgets/pulls/2/reviews", { event, body });
    expect((await review("wes", "APPROVE")).status).toBe(403); // own pull request
    expect((await review("rita", "APPROVE")).status).toBe(403); // read access only
    expect((await review("rita", "COMMENT", "nit")).status).toBe(201);
    expect((await review("olivia", "COMMENT")).status).toBe(400); // needs text
    expect((await review("olivia", "REQUEST_CHANGES", "please fix")).status).toBe(201);
    expect(await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/2"))).toMatchObject({ approvals: 0, changes_requested: 1 });
    const approved = await review("olivia", "APPROVE");
    expect(approved.status).toBe(201);
    expect(await j(approved)).toMatchObject({ state: "APPROVED", user: { username: "olivia" }, pull_number: 2 });
    expect(await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/2"))).toMatchObject({ approvals: 1, changes_requested: 0 });
    const list = await j(await api("rita", "GET", "/repos/acme/widgets/pulls/2/reviews"));
    expect(list.map((r: { state: string }) => r.state)).toEqual(["COMMENTED", "CHANGES_REQUESTED", "APPROVED"]);
    expect(seen.filter((e) => e.type === "pull_request_review")).toHaveLength(3);
  });

  test("merge commit: needs write, moves main, has two parents, records the sha", async () => {
    const before = await serverRef("refs/heads/main");
    const head = await serverRef("refs/heads/feature-a");
    expect((await api("rita", "PUT", "/repos/acme/widgets/pulls/2/merge", {})).status).toBe(403);
    expect((await api("outsider", "PUT", "/repos/acme/widgets/pulls/2/merge", {})).status).toBe(404);
    expect((await api("olivia", "PUT", "/repos/acme/widgets/pulls/2/merge", { sha: "0".repeat(40) })).status).toBe(409);
    const res = await api("olivia", "PUT", "/repos/acme/widgets/pulls/2/merge", { merge_method: "merge" });
    expect(res.status).toBe(200);
    const out = await j(res);
    expect(out).toMatchObject({ merged: true, method: "merge" });

    const after = await serverRef("refs/heads/main");
    expect(after).toBe(out.sha);
    expect(after).not.toBe(before);
    expect((await runGit(["--git-dir", bare(), "rev-list", "--parents", "-n1", after])).stdout.trim().split(" ")).toEqual([after, before, head]);

    // A fetch shows main moved.
    await ok(["fetch", "--quiet", remote("olivia"), "main:refs/remotes/origin/main"]);
    expect(await ok(["rev-parse", "refs/remotes/origin/main"])).toBe(after);
    expect(await ok(["show", "refs/remotes/origin/main:a.txt"])).toBe("a");

    const pr = await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/2"));
    expect(pr).toMatchObject({ state: "closed", merged: true, merge_commit_sha: after, merge_method: "merge", merged_by: { username: "olivia" } });
    expect(pr.mergeable).toBeUndefined();
    expect((await api("olivia", "GET", "/repos/acme/widgets/pulls/2/merge")).status).toBe(204);
    expect((await api("olivia", "PUT", "/repos/acme/widgets/pulls/2/merge", {})).status).toBe(409);
    expect((await api("olivia", "POST", "/repos/acme/widgets/pulls/2/reopen")).status).toBe(409);
    expect((await api("olivia", "PATCH", "/repos/acme/widgets/issues/2", { state: "open" })).status).toBe(409);
    expect(seen.some((e) => e.type === "pull_request" && e.action === "closed" && (e.payload.pull_request as { merged: boolean }).merged)).toBe(true);
    expect(pushes.at(-1)).toMatchObject({ pusher: { username: "olivia" }, updates: [{ ref: "refs/heads/main", old: before, new: after }] });
  });

  test("squash: one parent, the merged tree, message from the title", async () => {
    const head = await pushBranch("feature-b", "b.txt", "b\n");
    await pushBranch("feature-b", "b2.txt", "b2\n", "feature-b");
    const pr = await j(await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "Add b", body: "two commits", head: "feature-b" }));
    expect(pr.number).toBe(3);
    expect(head).not.toBe(pr.head.sha);
    expect((await api("olivia", "GET", "/repos/acme/widgets/pulls/3/commits")).status).toBe(200);
    expect(await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/3/commits"))).toHaveLength(2);

    const before = await serverRef("refs/heads/main");
    const res = await api("wes", "PUT", "/repos/acme/widgets/pulls/3/merge", { merge_method: "squash" });
    expect(res.status).toBe(200);
    const out = await j(res);
    const after = await serverRef("refs/heads/main");
    expect(after).toBe(out.sha);
    expect((await runGit(["--git-dir", bare(), "rev-list", "--parents", "-n1", after])).stdout.trim().split(" ")).toEqual([after, before]);
    const show = (path: string) => runGit(["--git-dir", bare(), "show", `${after}:${path}`]);
    expect((await show("b.txt")).stdout).toBe("b\n");
    expect((await show("b2.txt")).stdout).toBe("b2\n");
    expect((await show("a.txt")).stdout).toBe("a\n");
    expect((await runGit(["--git-dir", bare(), "log", "-1", "--format=%s%n%an", after])).stdout).toBe("Add b (#3)\nbuhtig\n");
    expect(await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/3"))).toMatchObject({ merged: true, merge_method: "squash", merge_commit_sha: after });

    await ok(["fetch", "--quiet", remote("olivia"), "main:refs/remotes/origin/main"]);
    expect(await ok(["rev-parse", "refs/remotes/origin/main"])).toBe(after);
  });
});

describe("mergeability", () => {
  test("a conflicting pull request is reported as not mergeable and cannot be merged", async () => {
    await pushBranch("conflict", "hello.txt", "one\nTWO from branch\nthree\n");
    await ok(["checkout", "--quiet", "main"]);
    await ok(["pull", "--quiet", remote("olivia"), "main"]);
    await writeFile(join(work, "hello.txt"), "one\nTWO from main\nthree\n");
    await ok(["commit", "--quiet", "-am", "main edits hello"]);
    await ok(["push", "--quiet", remote("olivia"), "main"]);

    const pr = await j(await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "Conflicting", head: "conflict" }));
    expect(pr).toMatchObject({ number: 4, mergeable: false, mergeable_state: "conflict", conflicting_files: ["hello.txt"] });
    const before = await serverRef("refs/heads/main");
    const res = await api("olivia", "PUT", "/repos/acme/widgets/pulls/4/merge", {});
    expect(res.status).toBe(409);
    expect((await j(res)).error.message).toContain("hello.txt");
    expect(await serverRef("refs/heads/main")).toBe(before);
    // Listings leave mergeability out.
    const listed = await j(await api("olivia", "GET", "/repos/acme/widgets/pulls"));
    expect(listed[0].mergeable).toBeUndefined();
  });

  test("unrelated histories are unknown", async () => {
    await ok(["checkout", "--quiet", "--orphan", "island"]);
    await ok(["rm", "-rf", "--quiet", "."]);
    await writeFile(join(work, "island.txt"), "alone\n");
    await ok(["add", "."]);
    await ok(["commit", "--quiet", "-m", "island"]);
    await ok(["push", "--quiet", remote("olivia"), "island:island"]);
    const pr = await j(await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "Island", head: "island" }));
    expect(pr).toMatchObject({ mergeable: null, mergeable_state: "unknown" });
    expect((await api("olivia", "PUT", "/repos/acme/widgets/pulls/5/merge", {})).status).toBe(409);
  });

  test("a pull request follows its branch; closing and reopening work; filters", async () => {
    const before = (await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/4"))).head.sha;
    // Fix the conflict on the branch: it becomes mergeable without touching the PR.
    await ok(["checkout", "--quiet", "conflict"]);
    await ok(["merge", "--quiet", "--no-edit", "-s", "ours", "main"]);
    await ok(["push", "--quiet", remote("olivia"), "conflict:conflict"]);
    const fixed = await j(await api("olivia", "GET", "/repos/acme/widgets/pulls/4"));
    expect(fixed.head.sha).not.toBe(before);
    expect(fixed).toMatchObject({ mergeable: true, mergeable_state: "clean" });

    expect((await api("rita", "PATCH", "/repos/acme/widgets/pulls/4", { title: "nope" })).status).toBe(403);
    const closed = await j(await api("wes", "POST", "/repos/acme/widgets/pulls/4/close"));
    expect(closed).toMatchObject({ state: "closed", merged: false });
    expect((await api("olivia", "PUT", "/repos/acme/widgets/pulls/4/merge", {})).status).toBe(409);
    const states = async (q: string) => (await j(await api("olivia", "GET", `/repos/acme/widgets/pulls?${q}`))).map((p: { number: number }) => p.number).sort();
    expect(await states("state=open")).toEqual([5]);
    expect(await states("state=closed")).toEqual([2, 3, 4]);
    expect(await states("state=all")).toEqual([2, 3, 4, 5]);
    expect(await states("state=all&head=conflict")).toEqual([4]);
    const reopened = await j(await api("wes", "PATCH", "/repos/acme/widgets/pulls/4", { state: "open", title: "Fixed conflict" }));
    expect(reopened).toMatchObject({ state: "open", title: "Fixed conflict" });

    // Now it merges with the default method.
    const res = await api("olivia", "PUT", "/repos/acme/widgets/pulls/4/merge", {});
    expect(res.status).toBe(200);
    expect((await runGit(["--git-dir", bare(), "show", "main:hello.txt"])).stdout).toBe("one\nTWO from branch\nthree\n");
  });
});

describe("git layer", () => {
  test("update-ref compares against the old value", async () => {
    const main = await serverRef("refs/heads/main");
    const other = await serverRef("refs/heads/feature-a");
    await expect(updateRef(bare(), "refs/heads/main", other, other, "test")).rejects.toBeInstanceOf(RefMovedError);
    expect(await serverRef("refs/heads/main")).toBe(main);
  });
});
