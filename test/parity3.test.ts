import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => r.json();
const remote = (who: string, repo = "widgets", owner = "acme") => {
  const u = new URL(`${srv.url}/${owner}/${repo}.git`);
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

let mainSha: string;

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "wes", "nina", "rita"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets", visibility: "public" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/nina", { permission: "write" });

  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(work, "README.md"), "hello\n");
  await mkdir(join(work, ".github"));
  await writeFile(join(work, ".github/CODEOWNERS"), "# owners\n*.md @olivia\n/src/ @wes\n");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "first"]);
  await ok(["push", "--quiet", remote("olivia"), "main"]);
  mainSha = await ok(["rev-parse", "HEAD"]);
});
afterAll(async () => {
  await srv.cleanup();
});

describe("commit statuses", () => {
  test("post, list and combine (worst of the latest per context)", async () => {
    expect((await api("rita", "POST", `/repos/acme/widgets/statuses/${mainSha}`, { state: "success" })).status).toBe(403);
    const posted = await api("wes", "POST", `/repos/acme/widgets/statuses/${mainSha}`, { state: "pending", context: "ci", description: "running", target_url: "https://ci.example/run/1" });
    expect(posted.status).toBe(201);
    expect(await j(posted)).toMatchObject({ sha: mainSha, context: "ci", state: "pending", creator: "wes" });

    await api("wes", "POST", `/repos/acme/widgets/statuses/${mainSha}`, { state: "success", context: "ci" });
    await api("wes", "POST", `/repos/acme/widgets/statuses/${mainSha}`, { state: "failure", context: "lint" });

    const list = await j(await api(null, "GET", `/repos/acme/widgets/commits/${mainSha}/statuses`));
    expect(list.length).toBe(3);
    const combined = await j(await api(null, "GET", `/repos/acme/widgets/commits/${mainSha}/status`));
    expect(combined).toMatchObject({ sha: mainSha, state: "failure" });
    // The ci context resolves to its latest (success) — the failure comes from lint.
    expect(combined.statuses.find((s: { context: string }) => s.context === "ci").state).toBe("success");
    expect((await api(null, "GET", `/repos/acme/widgets/commits/${"0".repeat(40)}/status`)).status).toBe(404);
  });
});

describe("forks and cross-repo pull requests", () => {
  test("a reader forks, pushes to the fork, and opens a PR back", async () => {
    const forked = await api("nina", "POST", "/repos/acme/widgets/forks");
    expect(forked.status).toBe(202);
    const fork = await j(forked);
    expect(fork).toMatchObject({ full_name: "nina/widgets", fork: true, parent: "acme/widgets", visibility: "public" });
    expect((await j(await api("olivia", "GET", "/repos/acme/widgets"))).forks_count).toBe(1);
    expect((await j(await api("olivia", "GET", "/repos/acme/widgets/forks"))).map((f: { full_name: string }) => f.full_name)).toEqual(["nina/widgets"]);
    // Twice is a conflict.
    expect((await api("nina", "POST", "/repos/acme/widgets/forks")).status).toBe(409);

    // Work in a clone of the fork, push a branch.
    const clone = join(srv.tmp, "clone");
    await mkdir(clone, { recursive: true });
    await ok(["init", "--quiet", "--initial-branch=main"], clone);
    await ok(["fetch", "--quiet", remote("nina", "widgets", "nina"), "main"], clone);
    await ok(["checkout", "--quiet", "-B", "main", "FETCH_HEAD"], clone);
    await ok(["checkout", "--quiet", "-B", "feature/fork"], clone);
    await mkdir(join(clone, "src"), { recursive: true });
    await writeFile(join(clone, "src/feature.txt"), "from the fork\n");
    await ok(["add", "."], clone);
    await ok(["commit", "--quiet", "-m", "fork work"], clone);
    await ok(["push", "--quiet", remote("nina", "widgets", "nina"), "feature/fork"], clone);

    const opened = await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "From the fork", head: "nina:feature/fork", base: "main" });
    expect(opened.status).toBe(201);
    const pr = await j(opened);
    expect(pr).toMatchObject({ number: 1, state: "open", head: { ref: "feature/fork", repo: "nina/widgets", label: "nina:feature/fork" }, base: { ref: "main" } });
    // The fork's objects are in the base repo: files and commits read fine.
    const files = await j(await api(null, "GET", "/repos/acme/widgets/pulls/1/files"));
    expect(files.map((f: { filename: string }) => f.filename)).toEqual(["src/feature.txt"]);
    const commits = await j(await api(null, "GET", "/repos/acme/widgets/pulls/1/commits"));
    expect(commits.length).toBe(1);
    // List filter by owner:branch.
    const list = await j(await api(null, "GET", "/repos/acme/widgets/pulls?head=nina:feature/fork"));
    expect(list.length).toBe(1);
    expect((await j(await api(null, "GET", "/repos/acme/widgets/pulls?head=other:feature/fork"))).length).toBe(0);
    PR_NUMBER = pr.number;
  });

  test("the fork branch moving updates the PR, and review requests clear on review; then it merges", async () => {
    const clone = join(srv.tmp, "clone");
    await ok(["commit", "--quiet", "--allow-empty", "-m", "more"], clone);
    await ok(["push", "--quiet", remote("nina", "widgets", "nina"), "feature/fork"], clone);
    const pr = await j(await api(null, "GET", `/repos/acme/widgets/pulls/${PR_NUMBER}`));
    const commits = await j(await api(null, "GET", `/repos/acme/widgets/pulls/${PR_NUMBER}/commits`));
    expect(commits.length).toBe(2);

    // Review requests: request olivia; a read-only user can't; the review clears it.
    expect((await api("rita", "POST", `/repos/acme/widgets/pulls/${PR_NUMBER}/requested_reviewers`, { reviewers: ["olivia"] })).status).toBe(403);
    expect(await j(await api("wes", "POST", `/repos/acme/widgets/pulls/${PR_NUMBER}/requested_reviewers`, { reviewers: ["olivia", "nina", "wes"] }))).toEqual({ reviewers: ["nina", "olivia"] });
    expect((await j(await api(null, "GET", `/repos/acme/widgets/pulls/${PR_NUMBER}`))).requested_reviewers).toEqual(["nina", "olivia"]);
    await api("olivia", "POST", `/repos/acme/widgets/pulls/${PR_NUMBER}/reviews`, { event: "APPROVE" });
    expect((await j(await api(null, "GET", `/repos/acme/widgets/pulls/${PR_NUMBER}`))).requested_reviewers).toEqual(["nina"]);

    const merged = await api("olivia", "PUT", `/repos/acme/widgets/pulls/${PR_NUMBER}/merge`, { merge_method: "squash" });
    expect(merged.status).toBe(200);
  });
});

let PR_NUMBER = 0;

describe("CODEOWNERS", () => {
  test("parsed rules are readable through the API", async () => {
    const res = await j(await api(null, "GET", "/repos/acme/widgets/codeowners"));
    expect(res.file).toBe(".github/CODEOWNERS");
    expect(res.rules).toEqual([
      { pattern: "*.md", owners: ["@olivia"] },
      { pattern: "/src/", owners: ["@wes"] },
    ]);
  });

  test("the merge gate demands an approving code owner", async () => {
    // A branch touching src/ (owned by @wes): olivia's approval is not enough.
    await ok(["checkout", "--quiet", "-B", "feature/owned", "main"]);
    await mkdir(join(work, "src"), { recursive: true });
    await writeFile(join(work, "src/owned.ts"), "export const x = 1;\n");
    await ok(["add", "."]);
    await ok(["commit", "--quiet", "-m", "owned change"]);
    await ok(["push", "--quiet", remote("olivia"), "feature/owned"]);
    const pr = await j(await api("nina", "POST", "/repos/acme/widgets/pulls", { title: "Owned change", head: "feature/owned", base: "main" }));
    PR2 = pr.number;

    const rule = await j(await api("olivia", "POST", "/repos/acme/widgets/branch-protections", { pattern: "main", required_approvals: 1, require_codeowners: true }));
    expect(rule).toMatchObject({ pattern: "main", required_approvals: 1, require_codeowners: true });

    // nina approves (nina can't approve others' PRs? nina has no write — approve needs write). olivia approves.
    await api("olivia", "POST", `/repos/acme/widgets/pulls/${PR2}/reviews`, { event: "APPROVE" });
    const blocked = await api("wes", "PUT", `/repos/acme/widgets/pulls/${PR2}/merge`, {});
    expect(blocked.status).toBe(409);
    expect((await j(blocked)).error.message).toContain("code owners approval required for src/owned.ts");

    // wes owns /src/ — his approval opens the gate.
    await api("wes", "POST", `/repos/acme/widgets/pulls/${PR2}/reviews`, { event: "APPROVE" });
    expect((await api("wes", "PUT", `/repos/acme/widgets/pulls/${PR2}/merge`, {})).status).toBe(200);
  });
});

let PR2 = 0;
