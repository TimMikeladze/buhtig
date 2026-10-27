import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
const tokens: Record<string, string> = {};

async function api(who: string | null, method: string, path: string, body?: unknown, raw?: Uint8Array): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined && raw === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" }) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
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

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "wes", "rita", "nina"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/rita", { permission: "read" });
  await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "crash on start" });

  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(work, "hello.txt"), "one\ntwo\nthree\n");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "first"]);
  await ok(["push", "--quiet", remote("olivia"), "main"]);
  // A branch for a draft pull request.
  await ok(["checkout", "--quiet", "-B", "feature/x"]);
  await writeFile(join(work, "hello.txt"), "one\ntwo\nthree\nfour\n");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "feature commit"]);
  await ok(["push", "--quiet", remote("olivia"), "feature/x"]);
});
afterAll(async () => {
  await srv.cleanup();
});

describe("releases", () => {
  test("a writer publishes a release; a missing tag is created at target_commitish", async () => {
    const created = await api("wes", "POST", "/repos/acme/widgets/releases", { tag_name: "v1.0.0", name: "First", body: "notes", target_commitish: "main" });
    expect(created.status).toBe(201);
    const rel = await j(created);
    expect(rel).toMatchObject({ tag_name: "v1.0.0", name: "First", draft: false, prerelease: false, creator: "wes", published_at: expect.any(String) });
    // The tag now exists in the repo.
    expect((await runGit(["--git-dir", repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!), "rev-parse", "refs/tags/v1.0.0"])).code).toBe(0);

    expect((await api("rita", "POST", "/repos/acme/widgets/releases", { tag_name: "v1.1.0" })).status).toBe(403);
    expect((await api("wes", "POST", "/repos/acme/widgets/releases", { tag_name: "v1.0.0" })).status).toBe(409);
    expect((await api("wes", "POST", "/repos/acme/widgets/releases", { tag_name: "v2.0.0", target_commitish: "nope" })).status).toBe(400);

    expect(await j(await api("rita", "GET", "/repos/acme/widgets/releases/latest"))).toMatchObject({ tag_name: "v1.0.0" });
    expect(await j(await api("rita", "GET", "/repos/acme/widgets/releases/tags/v1.0.0"))).toMatchObject({ tag_name: "v1.0.0" });

    // Drafts are not latest.
    await api("wes", "POST", "/repos/acme/widgets/releases", { tag_name: "v1.1.0", draft: true });
    expect(await j(await api("rita", "GET", "/repos/acme/widgets/releases/latest"))).toMatchObject({ tag_name: "v1.0.0" });
    const draft = (await j(await api("wes", "GET", "/repos/acme/widgets/releases"))).find((r: { tag_name: string }) => r.tag_name === "v1.1.0");
    expect(draft).toMatchObject({ draft: true, published_at: null });
    expect(await j(await api("wes", "PATCH", `/repos/acme/widgets/releases/${draft.id}`, { draft: false }))).toMatchObject({ draft: false, published_at: expect.any(String) });
    expect(await j(await api("rita", "GET", "/repos/acme/widgets/releases/latest"))).toMatchObject({ tag_name: "v1.1.0" });
  });

  test("assets upload, download and delete", async () => {
    const rel = await j(await api("wes", "GET", "/repos/acme/widgets/releases/tags/v1.0.0"));
    const up = await api("wes", "POST", `/repos/acme/widgets/releases/${rel.id}/assets?name=hello-bin`, undefined, new TextEncoder().encode("binary-bytes"));
    expect(up.status).toBe(201);
    const asset = await j(up);
    expect(asset).toMatchObject({ name: "hello-bin", size: 12, content_type: "application/octet-stream" });

    expect((await api("wes", "POST", `/repos/acme/widgets/releases/${rel.id}/assets?name=hello-bin`, undefined, new TextEncoder().encode("x"))).status).toBe(409);
    const down = await api("rita", "GET", `/repos/acme/widgets/releases/assets/${asset.id}`);
    expect(down.status).toBe(200);
    expect(new TextDecoder().decode(await down.arrayBuffer().then((b) => new Uint8Array(b)))).toBe("binary-bytes");
    expect((await api("wes", "DELETE", `/repos/acme/widgets/releases/assets/${asset.id}`)).status).toBe(204);
    expect((await api("rita", "GET", `/repos/acme/widgets/releases/assets/${asset.id}`)).status).toBe(404);
  });
});

describe("stars and topics", () => {
  test("star, unstar, counts and lists", async () => {
    expect((await api("wes", "PUT", "/user/starred/acme/widgets")).status).toBe(204);
    expect((await api("rita", "PUT", "/user/starred/acme/widgets")).status).toBe(204);
    expect((await api("rita", "PUT", "/user/starred/acme/widgets")).status).toBe(404); // already starred
    expect((await api("wes", "GET", "/user/starred/acme/widgets")).status).toBe(204);
    expect((await j(await api("wes", "GET", "/repos/acme/widgets"))).stargazers_count).toBe(2);
    expect((await j(await api("rita", "GET", "/user/starred"))).map((r: { full_name: string }) => r.full_name)).toEqual(["acme/widgets"]);
    expect((await j(await api("wes", "GET", "/repos/acme/widgets/stargazers"))).map((u: { username: string }) => u.username).sort()).toEqual(["rita", "wes"]);
    expect((await api("wes", "DELETE", "/user/starred/acme/widgets")).status).toBe(204);
    expect((await api("wes", "DELETE", "/user/starred/acme/widgets")).status).toBe(404); // not starred
  });

  test("topics: replace, validate, show in the repo", async () => {
    expect(await j(await api("wes", "PUT", "/repos/acme/widgets/topics", { names: ["Go", "cli", "go"] }))).toEqual({ names: ["cli", "go"] });
    expect((await j(await api("rita", "GET", "/repos/acme/widgets"))).topics).toEqual(["cli", "go"]);
    expect((await api("wes", "PUT", "/repos/acme/widgets/topics", { names: ["not valid"] })).status).toBe(400);
    expect((await api("rita", "PUT", "/repos/acme/widgets/topics", { names: [] })).status).toBe(403);
  });
});

describe("archived repos", () => {
  test("archiving blocks writes everywhere but PATCH and DELETE still work", async () => {
    expect((await api("rita", "PATCH", "/repos/acme/widgets", { archived: true })).status).toBe(403);
    expect(await j(await api("olivia", "PATCH", "/repos/acme/widgets", { archived: true }))).toMatchObject({ archived: true });

    expect((await api("wes", "POST", "/repos/acme/widgets/issues", { title: "nope" })).status).toBe(403);
    expect((await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "nope" })).status).toBe(403);
    expect((await api("wes", "PATCH", "/repos/acme/widgets/issues/1", { state: "closed" })).status).toBe(403);
    expect((await api("olivia", "PUT", "/repos/acme/widgets/collaborators/nina", { permission: "read" })).status).toBe(403);
    // Reads are fine.
    expect((await api("rita", "GET", "/repos/acme/widgets/issues")).status).toBe(200);
    // git push is refused.
    await writeFile(join(work, "hello.txt"), "archived\n");
    await ok(["add", "."]);
    await ok(["commit", "--quiet", "-m", "while archived"]);
    const push = await runGit(["push", "--quiet", remote("olivia"), "main"], { cwd: work, env: IDENT });
    expect(push.code).not.toBe(0);
    // An admin can un-archive (and then delete nothing; we need the repo after).
    expect(await j(await api("olivia", "PATCH", "/repos/acme/widgets", { archived: false }))).toMatchObject({ archived: false });
    expect((await api("wes", "POST", "/repos/acme/widgets/issues", { title: "writable again" })).status).toBe(201);
  });
});

describe("draft pull requests", () => {
  test("open as draft, cannot merge, then ready for review", async () => {
    const opened = await api("wes", "POST", "/repos/acme/widgets/pulls", { title: "add four", head: "feature/x", base: "main", draft: true });
    expect(opened.status).toBe(201);
    const pr = await j(opened);
    expect(pr).toMatchObject({ draft: true, state: "open" });
    expect((await api("wes", "PUT", "/repos/acme/widgets/pulls/" + pr.number + "/merge", {})).status).toBe(409);

    expect(await j(await api("wes", "PATCH", `/repos/acme/widgets/pulls/${pr.number}`, { draft: false }))).toMatchObject({ draft: false });
    // The list shows it as ready now.
    const list = await j(await api("rita", "GET", "/repos/acme/widgets/pulls"));
    expect(list.find((p: { number: number }) => p.number === pr.number)).toMatchObject({ draft: false });
    // Merge it to close the loop.
    expect((await api("olivia", "PUT", `/repos/acme/widgets/pulls/${pr.number}/merge`, { merge_method: "squash" })).status).toBe(200);
  });
});

describe("search", () => {
  test("repositories, issues and owners, scoped to what the caller can read", async () => {
    await api("nina", "POST", "/user/repos", { name: "widget-maker", description: "makes widgets", visibility: "public" });

    const repos = await j(await api("rita", "GET", "/search/repositories?q=widget"));
    expect(repos.total_count).toBe(2);
    expect(repos.items.map((r: { full_name: string }) => r.full_name).sort()).toEqual(["acme/widgets", "nina/widget-maker"]);

    const issues = await j(await api("rita", "GET", "/search/issues?q=crash"));
    expect(issues.items).toEqual([{ repo: "acme/widgets", number: 1, kind: "issue", title: "crash on start", state: "open" }]);

    const owners = await j(await api("nina", "GET", "/search/users?q=nin"));
    expect(owners.items).toEqual([{ name: "nina", kind: "user" }]);

    // A private repo an outsider cannot read stays out of results.
    await api("olivia", "POST", "/orgs/acme/repos", { name: "widget-secret", visibility: "private" });
    const outsider = await j(await api("nina", "GET", "/search/repositories?q=widget"));
    expect(outsider.items.map((r: { full_name: string }) => r.full_name)).not.toContain("acme/widget-secret");
    const member = await j(await api("olivia", "GET", "/search/repositories?q=widget"));
    expect(member.items.map((r: { full_name: string }) => r.full_name)).toContain("acme/widget-secret");
  });
});
