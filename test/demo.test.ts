import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git } from "../src/git/exec.ts";
import { repoDir } from "../src/services/repos.ts";
import { seedDemo, type DemoData } from "../src/services/demo.ts";
import { loadDistDir } from "../src/web/assets.ts";
import { demoCookie } from "../src/web/demo.ts";
import { makeTempDir, startTestServer, type TestServer } from "./helpers.ts";

const HTML = { accept: "text/html" };

async function fixtureWeb(): Promise<{ dir: string; assets: ReturnType<typeof loadDistDir> }> {
  const dir = await makeTempDir("buhtig-dist-");
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "index.html"), '<!doctype html><div id="root"></div>');
  await writeFile(join(dir, "assets/x-abc123.js"), "export {};");
  return { dir, assets: loadDistDir(dir) };
}

const cookieOf = (res: Response): string | null => res.headers.get("set-cookie");
/** Better Auth's session cookie, as `name=value` for a `cookie` header. */
const SESSION_COOKIE = "buhtig.session_token";
const pairOf = (setCookie: string): string => (setCookie.startsWith(SESSION_COOKIE) ? (setCookie.split(";")[0] as string) : "");

describe("demo seed", () => {
  let srv: TestServer;
  let data: DemoData;
  let dist: string;
  let session: string;
  const q = <T>(sql: string, ...params: (string | number)[]) => srv.ctx.db.query(sql).all(...params) as T[];

  beforeAll(async () => {
    const web = await fixtureWeb();
    dist = web.dir;
    srv = await startTestServer({ demo: true, web: web.assets });
    data = await seedDemo(srv.ctx);
    session = pairOf(cookieOf(await srv.fetch("/", { headers: HTML })) ?? "");
  });

  afterAll(async () => {
    await srv.cleanup();
    await rm(dist, { recursive: true, force: true });
  });

  const api = (path: string, init: RequestInit = {}) =>
    srv.fetch(`/api/v1${path}`, { ...init, headers: { cookie: session, "sec-fetch-site": "same-origin", ...init.headers } });

  test("users: demo is an admin, ana and ben exist", () => {
    expect(data.demo.is_admin).toBe(true);
    expect(q<{ username: string }>("SELECT username FROM user ORDER BY username").map((u) => u.username)).toEqual(["ana", "ben", "demo"]);
  });

  test("org acme with a team and members", () => {
    expect(data.acme.name).toBe("acme");
    expect(q<{ name: string }>("SELECT name FROM team WHERE organizationId = ?", data.acme.id).map((t) => t.name)).toEqual(["developers"]);
    expect(q("SELECT 1 FROM member WHERE organizationId = ?", data.acme.id).length).toBe(3);
  });

  test("acme/hello is public and demo/notes is private", async () => {
    const hello = await (await api("/repos/acme/hello")).json();
    expect(hello).toMatchObject({ name: "hello", visibility: "public", default_branch: "main" });
    const notes = await (await api("/repos/demo/notes")).json();
    expect(notes).toMatchObject({ name: "notes", visibility: "private" });
    expect((await srv.fetch("/api/v1/repos/demo/notes")).status).toBe(404);
  });

  test("hello has history, branches and an annotated tag", async () => {
    const dir = repoDir(srv.dataDir, data.hello);
    const log = (await git(["log", "--format=%s", "main"], { cwd: dir })).stdout.trim().split("\n");
    expect(log).toEqual(["Document usage in the README", "Add package.json and a version constant", "Add a greet helper", "Initial commit"]);
    const refs = (await git(["for-each-ref", "--format=%(refname:short) %(objecttype)"], { cwd: dir })).stdout.trim().split("\n");
    expect(refs).toEqual(["feature/greeting commit", "fix/typo commit", "main commit", "pull/2/head commit", "pull/3/head commit", "v0.1.0 tag"]);
    const files = (await git(["ls-tree", "-r", "--name-only", "main"], { cwd: dir })).stdout.trim().split("\n");
    expect(files).toEqual([".github/workflows/ci.yml", "README.md", "package.json", "src/lib/version.ts", "src/main.ts", "src/utils.ts"]);
    expect((await git(["fsck", "--strict"], { cwd: dir })).code).toBe(0);
  });

  test("issue #1 is labelled and assigned, with two comments", async () => {
    const issue = (await (await api("/repos/acme/hello/issues/1")).json()) as { title: string; labels: { name: string }[]; assignees: { username: string }[] };
    expect(issue.title).toBe("Greeting should support an excited mode");
    expect(issue.labels.map((l) => l.name)).toEqual(["enhancement"]);
    expect(issue.assignees.map((a) => a.username)).toEqual(["ana"]);
    expect(((await (await api("/repos/acme/hello/issues/1/comments")).json()) as unknown[]).length).toBe(2);
  });

  test("main is protected and needs one approval", async () => {
    const rules = (await (await api("/repos/acme/hello/branch-protections")).json()) as { pattern: string; required_approvals: number }[];
    expect(rules).toMatchObject([{ pattern: "main", required_approvals: 1 }]);
  });

  test("PR #2 is open, approved and mergeable; PR #3 is closed", async () => {
    const pr = (await (await api("/repos/acme/hello/pulls/2")).json()) as { state: string; approvals: number; mergeable: boolean; mergeable_state: string; user: { username: string } };
    expect(pr).toMatchObject({ state: "open", approvals: 1, mergeable: true, mergeable_state: "clean" });
    expect(pr.user.username).toBe("ana");
    const closed = (await (await api("/repos/acme/hello/pulls/3")).json()) as { state: string; merged: boolean };
    expect(closed).toMatchObject({ state: "closed", merged: false });
  });

  test("the webhook has a recorded delivery and its target can't resolve", async () => {
    const hooks = (await (await api("/repos/acme/hello/hooks")).json()) as { id: number; url: string; has_secret: boolean }[];
    expect(hooks.length).toBe(1);
    expect(new URL(hooks[0]!.url).hostname.endsWith(".invalid")).toBe(true);
    expect(JSON.stringify(hooks)).not.toContain("demo-secret");
    const deliveries = (await (await api(`/repos/acme/hello/hooks/${hooks[0]!.id}/deliveries`)).json()) as { status: string }[];
    expect(deliveries.length).toBeGreaterThanOrEqual(1);
    expect(deliveries[0]!.status).toBe("success");
  });

  test("the Actions tab has something to show: a finished run with logs", async () => {
    const runs = (await (await api("/repos/acme/hello/actions/runs")).json()) as {
      workflow_runs: { id: number; name: string; event: string; status: string; conclusion: string }[];
    };
    // The push run, plus one per pull request the seed opened. None is left hanging in `queued`.
    expect(runs.workflow_runs.length).toBeGreaterThanOrEqual(1);
    expect(runs.workflow_runs.every((r) => r.status === "completed")).toBe(true);
    const run = runs.workflow_runs[0]!;
    expect(run).toMatchObject({ name: "CI", event: "push", status: "completed", conclusion: "failure" });

    const jobs = (await (await api(`/repos/acme/hello/actions/runs/${run.id}/jobs`)).json()) as { jobs: { name: string; conclusion: string; id: number }[] };
    expect(jobs.jobs.map((job) => job.name)).toEqual(["test (1.1)", "test (1.2)", "publish"]);
    const failed = jobs.jobs.at(-1)!;
    expect(failed.conclusion).toBe("failure");

    const log = await (await api(`/repos/acme/hello/actions/jobs/${failed.id}/logs`)).text();
    expect(log).toContain("Process completed with exit code 1");
    // The seeded secret is masked in the log the way a real one would be.
    expect(log).not.toContain("npm_demo_not_a_real_token");

    const secrets = (await (await api("/repos/acme/hello/actions/secrets")).json()) as { secrets: { name: string }[] };
    expect(secrets.secrets.map((s) => s.name)).toEqual(["NPM_TOKEN"]);
    expect(JSON.stringify(secrets)).not.toContain("npm_demo_not_a_real_token");
  });

  test("the approved PR really merges under the protection rule", async () => {
    const res = await api("/repos/acme/hello/pulls/2/merge", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ merge_method: "squash" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ merged: true, method: "squash" });
    const pr = (await (await api("/repos/acme/hello/pulls/2")).json()) as { merged: boolean };
    expect(pr.merged).toBe(true);
  });
});

describe("demo sign-in", () => {
  let srv: TestServer;
  let dist: string;
  let plain: TestServer;

  beforeAll(async () => {
    const web = await fixtureWeb();
    dist = web.dir;
    srv = await startTestServer({ demo: true, web: web.assets });
    await seedDemo(srv.ctx);
    plain = await startTestServer({ web: web.assets });
  });

  afterAll(async () => {
    await srv.cleanup();
    await plain.cleanup();
    await rm(dist, { recursive: true, force: true });
  });

  const sessionCount = () => (srv.ctx.db.query("SELECT COUNT(*) AS n FROM session").get() as { n: number }).n;

  test("a page load without a cookie is signed in as demo", async () => {
    const res = await srv.fetch("/acme/hello", { headers: HTML });
    const cookie = cookieOf(res) ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const me = await srv.fetch("/api/v1/user", { headers: { cookie: pairOf(cookie) } });
    expect(me.status).toBe(200);
    expect(JSON.stringify(await me.json())).toContain('"demo"');
  });

  test("a valid session is kept, and page loads share one session row", async () => {
    const before = sessionCount();
    const first = pairOf(cookieOf(await srv.fetch("/", { headers: HTML })) ?? "");
    const second = pairOf(cookieOf(await srv.fetch("/other", { headers: HTML })) ?? "");
    expect(first).toBe(second);
    expect(sessionCount()).toBeLessThanOrEqual(before + 1);
    const kept = await srv.fetch("/", { headers: { ...HTML, cookie: first } });
    expect(cookieOf(kept)).toBeNull();
  });

  test("a stale cookie from a previous demo run is replaced", async () => {
    const res = await srv.fetch("/", { headers: { ...HTML, cookie: `${SESSION_COOKIE}=${"ab".repeat(32)}` } });
    const fresh = pairOf(cookieOf(res) ?? "");
    expect(fresh).toContain(`${SESSION_COOKIE}=`);
    const me = await srv.fetch("/api/v1/user", { headers: { cookie: fresh } });
    expect(me.status).toBe(200);
  });

  test("a cookie merely ending in the session name does not count", async () => {
    const res = await srv.fetch("/", { headers: { ...HTML, cookie: `x_${SESSION_COOKIE}=abc` } });
    expect(cookieOf(res)).toContain(`${SESSION_COOKIE}=`);
  });

  test("/login stays signed out, and only a stale cookie is cleared there", async () => {
    expect(cookieOf(await srv.fetch("/login", { headers: HTML }))).toBeNull();
    const stale = await srv.fetch("/login", { headers: { ...HTML, cookie: `${SESSION_COOKIE}=nope` } });
    expect(cookieOf(stale)).toContain("Max-Age=0");
  });

  test("only page navigations get a session: not assets, the API, HEAD or other Accept types", async () => {
    const before = sessionCount();
    const paths: [string, RequestInit][] = [
      ["/assets/x-abc123.js", {}],
      ["/api/v1/repos/acme/hello", {}],
      ["/api/v1/repos/acme/hello", { headers: HTML }],
      ["/healthz", { headers: HTML }],
      ["/other", { method: "HEAD", headers: HTML }],
      ["/other", { headers: { accept: "application/json" } }],
    ];
    for (const [path, init] of paths) expect(cookieOf(await srv.fetch(path, init))).toBeNull();
    expect(sessionCount()).toBe(before);
  });

  test("a foreign Host or a cross-site navigation gets no session", async () => {
    const { ctx } = srv;
    const port = new URL(ctx.url).port;
    expect(await demoCookie(ctx, "/", new Headers({ host: `127.0.0.1:${port}` }))).toContain(`${SESSION_COOKIE}=`);
    expect(await demoCookie(ctx, "/", new Headers({ host: `localhost:${port}` }))).toContain(`${SESSION_COOKIE}=`);
    expect(await demoCookie(ctx, "/", new Headers({ host: `evil.example:${port}` }))).toBeNull();
    expect(await demoCookie(ctx, "/", new Headers({ host: `127.0.0.1.evil.example:${port}` }))).toBeNull();
    expect(await demoCookie(ctx, "/", new Headers({ host: "127.0.0.1" }))).toBeNull();
    expect(await demoCookie(ctx, "/", new Headers({ host: `127.0.0.1:${port}`, "sec-fetch-site": "cross-site" }))).toBeNull();
  });

  test("outside demo mode no session is ever issued", async () => {
    expect(cookieOf(await plain.fetch("/", { headers: HTML }))).toBeNull();
  });
});

describe("demo readiness", () => {
  test("requests wait until the server is ready", async () => {
    let open!: () => void;
    const ready = new Promise<void>((resolve) => (open = resolve));
    const srv = await startTestServer({ ready });
    try {
      let answered = false;
      const res = srv.fetch("/healthz").then((r) => {
        answered = true;
        return r;
      });
      await Bun.sleep(100);
      expect(answered).toBe(false);
      open();
      expect((await res).status).toBe(200);
    } finally {
      await srv.cleanup();
    }
  });
});
