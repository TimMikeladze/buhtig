import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRemote, resolveUpstream } from "../src/services/mirrors.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { git, gitEnv } from "../src/git/exec.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
const api = (who: string, method: string, path: string, body?: unknown) => srv.fetch(`/api/v1${path}`, {
  method, headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

beforeAll(async () => {
  srv = await startTestServer({ mirrorScheduler: false });
  for (const name of ["operator", "member"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "audit-password-long", isAdmin: name === "operator" });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "audit" }).token;
  }
  createRemote(srv.ctx.db, { name: "corporate", kind: "git", base_url: "https://git.example.com/team", token: "test-instance-secret" });
  await api("member", "POST", "/user/repos", { name: "mirror" });
  await api("operator", "POST", "/user/repos", { name: "mirror" });
});
afterAll(async () => { await srv.cleanup(); });

test("instance credentials cannot be selected by ordinary repo owners", async () => {
  const res = await api("member", "PUT", "/repos/member/mirror/mirror", { remote: "corporate", url: "http://127.0.0.1/attacker.git" });
  expect(res.status).toBe(403);
});

test("legacy mirrors need explicit administrator approval before receiving instance credentials", async () => {
  const authorization: (string | null)[] = [];
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => { authorization.push(req.headers.get("authorization")); return new Response("not git", { status: 404 }); } });
  try {
    const remote = createRemote(srv.ctx.db, { name: "legacy-fixture", kind: "git", base_url: upstream.url.toString(), token: "legacy-instance-token" });
    await api("member", "POST", "/user/repos", { name: "legacy", mirror: { url: `${upstream.url}repo.git` } });
    const repo = srv.ctx.db.query<{ id: number }, []>("SELECT id FROM repos WHERE name = 'legacy'").get()!;
    srv.ctx.db.query("UPDATE mirrors SET remote_id = ? WHERE repo_id = ?").run(remote.id, repo.id);
    authorization.length = 0;
    await api("member", "POST", "/repos/member/legacy/mirror/sync");
    expect(authorization.length).toBeGreaterThan(0);
    expect(authorization.every((header) => header === null)).toBe(true);
  } finally { await upstream.stop(true); }
});

test("authorized remotes cannot send credentials to another origin or outside their path", async () => {
  for (const url of ["http://127.0.0.1/attacker.git", "https://git.example.com/other/repo.git", "https://git.example.com/team/../other.git"]) {
    const res = await api("operator", "PUT", "/repos/operator/mirror/mirror", { remote: "corporate", url });
    expect(res.status).toBe(400);
  }
});

test("ordinary public mirroring does not inherit automatically matched credentials", async () => {
  const resolved = await resolveUpstream(srv.ctx.db, { url: "https://git.example.com/team/public.git" });
  expect(resolved.remote?.token ?? null).toBeNull();
});

test("mirror hostnames cannot alter curl's DNS pin syntax", async () => {
  for (const host of ["+fixture.invalid", "-fixture.invalid", "*.fixture.invalid"]) {
    await expect(resolveUpstream(srv.ctx.db, { url: `http://${host}/repo.git` })).rejects.toThrow(/hostname/);
  }
});

test.each([{ ip: "127.0.0.1", family: 4 as const }, { ip: "::1", family: 6 as const }])("Git connects to validated $ip without resolving the hostname again", async ({ ip, family }) => {
  let requests = 0;
  const upstream = Bun.serve({ hostname: ip, port: 0, fetch: () => { requests++; return new Response("not git", { status: 404 }); } });
  try {
    const { pinnedGitHttpArgs } = await import("../src/git/network.ts");
    const url = new URL(`http://fixture.invalid:${upstream.port}/repo.git`);
    const args = pinnedGitHttpArgs({ url, ip, family });
    await git([...args, "ls-remote", url.href], { network: true });
    expect(requests).toBeGreaterThan(0);
  } finally { await upstream.stop(true); }
});

test("ordinary Git children cannot make implicit network requests", async () => {
  let requests = 0;
  const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { requests++; return new Response("not git", { status: 404 }); } });
  try {
    const result = await git(["ls-remote", receiver.url.toString()]);
    expect(result.code).not.toBe(0);
    expect(requests).toBe(0);
  } finally { await receiver.stop(true); }
});

test("mirrors refuse HTTP redirects instead of fetching an unchecked destination", async () => {
  let requests = 0;
  const destination = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { requests++; return new Response("not git", { status: 404 }); } });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 302, headers: { location: `${destination.url}redirected.git/info/refs?service=git-upload-pack` } }) });
  try {
    const response = await api("member", "POST", "/user/repos", { name: "redirect-mirror", mirror: { url: `${upstream.url}repo.git` } });
    expect(response.status).toBe(201);
    const body = await response.json() as { mirror: { last_error: string | null } };
    expect(body.mirror.last_error).not.toBeNull();
    expect(requests).toBe(0);
  } finally { await upstream.stop(true); await destination.stop(true); }
});

test("dumb HTTP alternate object stores cannot escape the validated mirror origin", async () => {
  let requests = 0;
  const destination = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { requests++; return new Response("missing", { status: 404 }); } });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/info/refs")) return new Response(`${"a".repeat(40)}\trefs/heads/main\n`);
    if (path.endsWith("/HEAD")) return new Response("ref: refs/heads/main\n");
    if (path.endsWith("/objects/info/http-alternates")) return new Response(`${destination.url}objects\n`);
    if (path.endsWith("/objects/info/packs")) return new Response("");
    return new Response("missing", { status: 404 });
  } });
  try {
    const response = await api("member", "POST", "/user/repos", { name: "alternate-mirror", mirror: { url: `${upstream.url}repo.git` } });
    expect(response.status).toBe(201);
    expect(requests).toBe(0);
  } finally { await upstream.stop(true); await destination.stop(true); }
});

test("remote-only search rejects ordinary accounts before using instance credentials", async () => {
  const res = await api("member", "GET", "/search/remote?q=type:code%20confidential");
  expect(res.status).toBe(403);
});

test("authorized remote search stays available and refuses upstream redirects", async () => {
  let redirected = 0;
  let redirect = false;
  const destination = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { redirected++; return Response.json({ items: [] }); } });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => {
    if (req.headers.get("authorization") !== "Bearer search-fixture-token") return new Response("missing credentials", { status: 401 });
    if (redirect) return new Response(null, { status: 302, headers: { location: `${destination.url}stolen` } });
    return Response.json({ items: [{ full_name: "private/example", description: "private fixture", html_url: "https://example.com/private/example", stargazers_count: 0, private: true }] }, { headers: { "x-ratelimit-remaining": "100" } });
  } });
  try {
    createRemote(srv.ctx.db, { name: "search-fixture", kind: "github", base_url: upstream.url.toString(), token: "search-fixture-token" });
    const owner = await (await api("operator", "GET", "/search/remote?q=type:repo%20private-fixture")).json() as { repositories: { full_name: string }[] };
    expect(owner.repositories.map((r) => r.full_name)).toEqual(["private/example"]);
    expect((await api("member", "GET", "/search/remote?q=type:repo%20private-fixture")).status).toBe(403);
    const ordinary = await (await api("member", "GET", "/search?q=type:repo%20private-fixture")).json() as { remote: { available: boolean } };
    expect(ordinary.remote.available).toBe(false);
    redirect = true;
    await api("operator", "GET", "/search/remote?q=type:repo%20redirect-fixture");
    expect(redirected).toBe(0);
  } finally { await upstream.stop(true); await destination.stop(true); }
});

test("external pushes cannot install replacement or server-owned refs", async () => {
  expect((await api("operator", "POST", "/user/repos", { name: "protected", visibility: "public" })).status).toBe(201);
  await api("operator", "PUT", "/repos/operator/protected/collaborators/member", { permission: "write" });
  const work = join(srv.tmp, "replace-work");
  await mkdir(work);
  const env = { GIT_AUTHOR_NAME: "Audit", GIT_AUTHOR_EMAIL: "audit@example.com", GIT_COMMITTER_NAME: "Audit", GIT_COMMITTER_EMAIL: "audit@example.com" };
  const ok = async (args: string[]) => {
    const r = await runGit(args, { cwd: work, env });
    if (r.code) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(work, "file.txt"), "protected content");
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "original"]);
  const original = await ok(["rev-parse", "HEAD"]);
  const url = new URL(`${srv.url}/operator/protected.git`);
  url.username = "member";
  url.password = tokens.member!;
  await ok(["push", "--quiet", url.toString(), "main"]);
  await api("operator", "POST", "/repos/operator/protected/branch-protections", { pattern: "main", require_pr: true });
  await writeFile(join(work, "file.txt"), "replacement content");
  await ok(["add", "."]);
  const tree = await ok(["write-tree"]);
  const replacement = await ok(["commit-tree", tree, "-m", "replacement"]);
  for (const ref of [`refs/replace/${original}`, "refs/pull/42/head", "refs/buhtig/owned"]) {
    const result = await runGit(["push", "--quiet", url.toString(), `${replacement}:${ref}`], { cwd: work });
    expect(result.code).not.toBe(0);
  }
  const raw = await srv.fetch("/api/v1/repos/operator/protected/raw/main/file.txt");
  expect(await raw.text()).toBe("protected content");

  // Existing replacement refs on disk must not influence server reads either.
  const repo = srv.ctx.db.query<{ id: number }, []>("SELECT id FROM repos WHERE name = 'protected'").get()!;
  const { repoDir, getRepoById } = await import("../src/services/repos.ts");
  const dir = repoDir(srv.dataDir, getRepoById(srv.ctx.db, repo.id)!);
  await git(["update-ref", `refs/replace/${original}`, replacement], { cwd: dir });
  expect(await (await srv.fetch("/api/v1/repos/operator/protected/raw/main/file.txt")).text()).toBe("protected content");
  expect(gitEnv({ GIT_NO_REPLACE_OBJECTS: "0", GIT_NO_LAZY_FETCH: "0" }).GIT_NO_REPLACE_OBJECTS).toBe("1");
});
