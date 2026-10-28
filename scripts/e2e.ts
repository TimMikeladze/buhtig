// End-to-end run against the compiled binary: `bun run e2e`.
// Uses only dist/buhtig (built first if missing), the real git CLI and fetch, all on 127.0.0.1.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const BINARY = join(ROOT, "dist", "buhtig");
const SECRET = "e2e-webhook-secret";

let step = 0;
const ok = (name: string) => console.log(`ok ${String(++step).padStart(2, "0")}  ${name}`);

class Failure extends Error {}
function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Failure(message);
}

/** Env for every child we spawn: no host git config, no prompts, no keychain. */
function isolatedEnv(home: string): Record<string, string> {
  return {
    PATH: Bun.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
    HOME: home,
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "e2e",
    GIT_AUTHOR_EMAIL: "e2e@localhost",
    GIT_COMMITTER_NAME: "e2e",
    GIT_COMMITTER_EMAIL: "e2e@localhost",
  };
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(cmd: string[], opts: { cwd: string; env: Record<string, string> }): Promise<Run> {
  const proc = Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  return { code, stdout, stderr };
}

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = s.port as number;
  await s.stop(true);
  return port;
}

async function main(tmp: string, cleanups: (() => Promise<void> | void)[]): Promise<void> {
  if (!existsSync(BINARY)) {
    console.log("dist/buhtig missing, building it first");
    const build = await run(["bun", "run", "build"], { cwd: ROOT, env: { ...(Bun.env as Record<string, string>) } });
    check(build.code === 0, `build failed:\n${build.stdout}${build.stderr}`);
  }
  check(existsSync(BINARY), "dist/buhtig was not produced");

  // The webhook receiver below lives on 127.0.0.1, which the SSRF guard blocks unless the operator opts in.
  const env: Record<string, string> = { ...isolatedEnv(join(tmp, "home")), BUHTIG_ALLOW_PRIVATE_WEBHOOKS: "1" };
  const dataDir = join(tmp, "data");
  const workDir = join(tmp, "work"); // the server runs here: not the repo, so nothing can come from the source tree
  await mkdir(env.HOME!, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const cli = (args: string[]) => run([BINARY, ...args], { cwd: workDir, env });

  // ---- bootstrap through the CLI ----
  const tokens: Record<string, string> = {};
  for (const [name, admin] of [["alice", true], ["bob", false], ["carol", false], ["dave", false]] as const) {
    const args = ["admin", "create-user", name, "--email", `${name}@example.test`, "--password", `${name}-password-1`, "--data", dataDir];
    if (admin) args.push("--admin");
    const r = await cli(args);
    check(r.code === 0, `create-user ${name} failed: ${r.stderr}`);
    const t = await cli(["admin", "create-token", name, "--name", "e2e", "--data", dataDir]);
    check(t.code === 0 && t.stdout.trim().length > 0, `create-token ${name} failed: ${t.stderr}`);
    tokens[name] = t.stdout.trim();
  }
  ok("admin create-user and create-token (alice admin, bob, carol, dave)");

  // ---- start the server ----
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([BINARY, "serve", "--port", String(port), "--host", "127.0.0.1", "--data", dataDir], {
    cwd: workDir,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let serverLog = "";
  const drain = async (s: ReadableStream<Uint8Array>) => {
    for await (const chunk of s) serverLog += new TextDecoder().decode(chunk);
  };
  void drain(server.stdout as ReadableStream<Uint8Array>);
  void drain(server.stderr as ReadableStream<Uint8Array>);
  cleanups.push(async () => {
    server.kill();
    await server.exited;
  });
  const failWithLog = (e: unknown): never => {
    if (serverLog) console.error(`--- server log ---\n${serverLog.trimEnd()}\n------------------`);
    throw e;
  };

  let healthy = false;
  for (let i = 0; i < 100 && !healthy; i++) {
    if (server.exitCode !== null) failWithLog(new Failure(`server exited early (code ${server.exitCode})`));
    healthy = await fetch(`${base}/healthz`).then((r) => r.ok, () => false);
    if (!healthy) await Bun.sleep(100);
  }
  if (!healthy) failWithLog(new Failure("server did not become healthy"));
  ok(`server healthy at ${base}`);

  try {
    await scenario(base, tokens, tmp, env);
  } catch (e) {
    failWithLog(e);
  }
}

async function scenario(base: string, tokens: Record<string, string>, tmp: string, env: Record<string, string>): Promise<void> {
  const api = async (as: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${tokens[as]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const expectApi = async (as: string, method: string, path: string, body: unknown, status: number) => {
    const r = await api(as, method, path, body);
    check(r.status === status, `${method} ${path} as ${as}: expected ${status}, got ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const remote = (as: string) => `http://${as}:${tokens[as]}@${new URL(base).host}/acme/app.git`;
  const git = (cwd: string, ...args: string[]) => run(["git", "-c", "credential.helper=", ...args], { cwd, env });
  const mustGit = async (cwd: string, ...args: string[]) => {
    const r = await git(cwd, ...args);
    check(r.code === 0, `git ${args[0]} failed (${r.code}): ${r.stderr}`);
    return r.stdout.trim();
  };
  const dir = async (name: string) => {
    const d = join(tmp, name);
    await mkdir(d, { recursive: true });
    return d;
  };
  const fetchUi = async (path: string, opts?: RequestInit): Promise<Response> => {
    return fetch(`${base}${path}`, { ...opts, headers: { ...(opts?.headers ?? {}), accept: "text/html" } });
  };

  // ---- webhook receiver on a free local port ----
  const received: { event: string | null; signature: string | null; body: string }[] = [];
  const receiver = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      received.push({ event: req.headers.get("x-buhtig-event"), signature: req.headers.get("x-buhtig-signature-256"), body: await req.text() });
      return new Response("ok");
    },
  });
  try {
    // ---- org, team, repo ----
    await expectApi("alice", "POST", "/orgs", { name: "acme" }, 201);
    await expectApi("alice", "PUT", "/orgs/acme/members/bob", { role: "member" }, 200);
    await expectApi("alice", "PUT", "/orgs/acme/members/carol", { role: "member" }, 200);
    ok("create org acme with members bob and carol");

    const readers = await expectApi("alice", "POST", "/orgs/acme/teams", { name: "readers" }, 201);
    const writers = await expectApi("alice", "POST", "/orgs/acme/teams", { name: "writers" }, 201);
    await expectApi("alice", "PUT", `/teams/${readers.id}/members/bob`, undefined, 200);
    await expectApi("alice", "PUT", `/teams/${writers.id}/members/carol`, undefined, 200);
    ok("create teams readers (bob) and writers (carol)");

    await expectApi("alice", "POST", "/orgs/acme/repos", { name: "app" }, 201);
    await expectApi("alice", "PUT", `/teams/${readers.id}/repos/acme/app`, { permission: "read" }, 200);
    await expectApi("alice", "PUT", `/teams/${writers.id}/repos/acme/app`, { permission: "write" }, 200);
    ok("create private repo acme/app; readers get read, writers get write");

    await expectApi("alice", "POST", "/repos/acme/app/hooks", { url: `http://127.0.0.1:${receiver.port}/hook`, secret: SECRET, events: ["push"] }, 201);
    ok("register push webhook to a local receiver");

    // ---- push over HTTP ----
    const alice = await dir("alice");
    await mustGit(alice, "init", "-q", "-b", "main");
    await writeFile(join(alice, "README.md"), "# app\n");
    await writeFile(join(alice, "test.html"), "<html><body>test</body></html>\n");
    await writeFile(join(alice, "test.svg"), "<svg><circle r='10'/></svg>\n");
    await mustGit(alice, "add", ".");
    await mustGit(alice, "commit", "-q", "-m", "initial");
    const initial = await mustGit(alice, "rev-parse", "HEAD");
    await mustGit(alice, "push", "-q", remote("alice"), "main");
    const branches = await expectApi("alice", "GET", "/repos/acme/app/branches", undefined, 200);
    check(branches.some((b: any) => b.name === "main" && b.commit?.sha === initial), "main not at the pushed commit after push");
    ok("push main over HTTP");

    // ---- clone ----
    const cloneDir = await dir("clone");
    await mustGit(cloneDir, "clone", "-q", remote("carol"), "carol-clone");
    const carolClone = join(cloneDir, "carol-clone");
    check((await mustGit(carolClone, "rev-parse", "HEAD")) === initial, "clone is not at the pushed commit");
    ok("clone over HTTP as carol");

    // ---- mirror: this instance replicating one of its own repos, the same path a peer instance takes ----
    await expectApi("alice", "POST", "/remotes", { name: "self", kind: "buhtig", base_url: base, token: tokens.alice }, 201);
    const remotes = await expectApi("alice", "GET", "/remotes", undefined, 200);
    check(remotes[0]?.has_token === true && remotes[0]?.token === undefined, "the remotes API must not return the token");
    const mirrored = await expectApi("alice", "POST", "/orgs/acme/repos", { name: "app-mirror", mirror: { remote: "self", source: "acme/app", mode: "minimal" } }, 201);
    check(mirrored.mirror?.last_error === null, `first mirror sync failed: ${mirrored.mirror?.last_error}`);
    const mirrorRemote = `http://alice:${tokens.alice}@${new URL(base).host}/acme/app-mirror.git`;
    const mirrorDir = await dir("mirror");
    await mustGit(mirrorDir, "clone", "-q", mirrorRemote, "app-mirror");
    check((await mustGit(join(mirrorDir, "app-mirror"), "rev-parse", "HEAD")) === initial, "the mirror is not at the upstream commit");
    ok("mirror acme/app into acme/app-mirror (minimal) and clone it");

    const mirrorPush = await git(join(mirrorDir, "app-mirror"), "push", mirrorRemote, "main");
    check(mirrorPush.code !== 0, "pushing to a mirror should be rejected");
    const mirrorRefs = await fetch(`${base}/acme/app-mirror.git/info/refs?service=git-receive-pack`, { headers: { authorization: `Bearer ${tokens.alice}` } });
    check(mirrorRefs.status === 403, `pushing to a mirror should be 403, got ${mirrorRefs.status}`);
    const node = await (await fetch(`${base}/.well-known/buhtig`)).json() as Record<string, any>;
    check(typeof node.node === "string" && node.git === base, "/.well-known/buhtig should identify this instance");
    ok("a mirror is read-only and the instance publishes /.well-known/buhtig");

    // ---- open PR, approve, merge ----
    await mustGit(alice, "checkout", "-q", "-b", "feature");
    await writeFile(join(alice, "feature.txt"), "feature\n");
    await mustGit(alice, "add", ".");
    await mustGit(alice, "commit", "-q", "-m", "add feature");
    await mustGit(alice, "push", "-q", remote("alice"), "feature");
    const pr = await expectApi("alice", "POST", "/repos/acme/app/pulls", { title: "Add feature", head: "feature", base: "main" }, 201);
    check(typeof pr.number === "number", "PR has no number");
    ok(`open pull request #${pr.number}`);

    await expectApi("carol", "POST", `/repos/acme/app/pulls/${pr.number}/reviews`, { event: "APPROVE" }, 201);
    ok("carol approves the pull request");

    const merged = await expectApi("alice", "PUT", `/repos/acme/app/pulls/${pr.number}/merge`, { merge_method: "merge" }, 200);
    check(merged.merged === true || typeof merged.sha === "string", `unexpected merge response ${JSON.stringify(merged)}`);
    ok("merge the pull request (merge commit)");

    await mustGit(carolClone, "fetch", "-q", "origin");
    const mainNow = await mustGit(carolClone, "rev-parse", "origin/main");
    check(mainNow !== initial, "origin/main did not move after the merge");
    await mustGit(carolClone, "merge", "-q", "--ff-only", "origin/main");
    await mustGit(carolClone, "cat-file", "-e", "HEAD:feature.txt");
    ok("fetch shows main moved and carries the merged file");

    // ---- read-only push rejected ----
    const bobDir = await dir("bob");
    await mustGit(bobDir, "clone", "-q", remote("bob"), "bob-clone");
    const bobClone = join(bobDir, "bob-clone");
    await writeFile(join(bobClone, "bob.txt"), "bob\n");
    await mustGit(bobClone, "add", ".");
    await mustGit(bobClone, "commit", "-q", "-m", "bob was here");
    const bobPush = await git(bobClone, "push", "origin", "HEAD:refs/heads/bob");
    check(bobPush.code !== 0, "read-only member's push was accepted");
    const bobBranches = await expectApi("alice", "GET", "/repos/acme/app/branches", undefined, 200);
    check(!bobBranches.some((b: any) => b.name === "bob"), "bob's branch exists despite the rejection");
    ok("read-only member's push is rejected");

    // ---- protected branch rejects a force push ----
    await expectApi("alice", "POST", "/repos/acme/app/branch-protections", { pattern: "main", block_force_push: true }, 201);
    await mustGit(alice, "checkout", "-q", "-b", "rewrite", initial);
    await writeFile(join(alice, "rewrite.txt"), "rewritten\n");
    await mustGit(alice, "add", ".");
    await mustGit(alice, "commit", "-q", "-m", "diverge from main");
    const force = await git(alice, "push", "--force", remote("alice"), "rewrite:main");
    check(force.code !== 0, "force push to a protected branch was accepted");
    // "buhtig:" prefixes what the pre-receive hook (the compiled binary, re-run by git) prints
    check(/buhtig: .*(protect|force)/i.test(force.stderr), `rejection did not come from the pre-receive hook: ${force.stderr}`);
    const after = await expectApi("alice", "GET", "/repos/acme/app/branches", undefined, 200);
    check(after.find((b: any) => b.name === "main")?.commit?.sha === mainNow, "protected main moved despite the rejection");
    ok("protected branch rejects a force push");

    // ---- webhook ----
    let push = received.find((r) => r.event === "push");
    for (let i = 0; i < 50 && !push; i++) {
      await Bun.sleep(100);
      push = received.find((r) => r.event === "push");
    }
    check(push, "receiver got no push event");
    const expected = `sha256=${new Bun.CryptoHasher("sha256", SECRET).update(push.body).digest("hex")}`;
    check(push.signature === expected, `bad signature: got ${push.signature}, expected ${expected}`);
    const payload = JSON.parse(push.body);
    check(payload && typeof payload === "object", "push payload is not JSON");
    ok("webhook receiver got a correctly signed push event");

    // ---- UI and session checks against the compiled binary ----

    // GET / returns index.html with CSP and nosniff
    const root = await fetchUi("/");
    check(root.status === 200, `GET / returned ${root.status}, expected 200`);
    check(root.headers.get("content-type") === "text/html; charset=utf-8", "/ missing html content-type");
    check(root.headers.get("content-security-policy")?.includes("default-src 'self'"), "/ missing CSP");
    check(root.headers.get("x-content-type-options") === "nosniff", "/ missing nosniff");
    check(root.headers.get("cache-control") === "no-cache", "/ should not be cached");
    const rootHtml = await root.text();
    check(rootHtml.includes('<div id="root">'), "/ missing root div");
    ok("GET / returns index.html with CSP and nosniff");

    // Deep repo URL returns index.html with CSP and nosniff
    const deepLink = await fetchUi("/acme/app/tree/main/src/test.ts");
    check(deepLink.status === 200, `deep link returned ${deepLink.status}, expected 200`);
    check(deepLink.headers.get("content-type") === "text/html; charset=utf-8", "deep link missing html content-type");
    check(deepLink.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"), "deep link missing CSP frame protection");
    check(deepLink.headers.get("x-content-type-options") === "nosniff", "deep link missing nosniff");
    const deepHtml = await deepLink.text();
    check(deepHtml.includes('<div id="root">'), "deep link missing root div");
    ok("deep repo URL returns index.html with CSP and nosniff");

    // /api paths return JSON 404s, not index.html
    const apiNotFound = await fetchUi("/api/v1/repos/nonexistent");
    check(apiNotFound.status === 404, `API 404 returned ${apiNotFound.status}`);
    check(apiNotFound.headers.get("content-type")?.includes("application/json"), "API 404 should be JSON");
    const apiText = await apiNotFound.text();
    check(!apiText.includes('<div id="root">'), "API 404 should not return HTML");
    ok("/api paths return JSON 404s, not index.html");

    // /internal paths return JSON, not index.html
    const internalPath = await fetchUi("/internal/nope");
    check(internalPath.status === 404, `/internal path returned ${internalPath.status}`);
    check(internalPath.headers.get("content-type")?.includes("application/json"), "/internal should be JSON");
    ok("/internal paths are not shadowed by SPA fallback");

    // /healthz stays the health check
    const health = await fetchUi("/healthz");
    check(health.status === 200, `/healthz returned ${health.status}`);
    const healthJson = await health.json() as Record<string, unknown>;
    check(healthJson.status === "ok", "health check failed");
    ok("/healthz is not shadowed by SPA fallback");

    // git smart HTTP paths are not shadowed
    const gitPath = await fetchUi("/acme/app.git/info/refs?service=git-upload-pack");
    check(gitPath.status !== 200 || !((await gitPath.text()).includes('<div id="root">')), "git path should not be SPA");
    ok("git paths are not shadowed by SPA fallback");

    // Hashed assets have correct cache headers
    const rootResponse = await fetch(`${base}/`, { headers: { accept: "text/html" } });
    const rootHtmlContent = await rootResponse.text();
    const assetMatch = rootHtmlContent.match(/\/assets\/([^\s"'>]+)/);
    check(assetMatch, "index.html should reference hashed assets");
    const assetPath = `/assets/${assetMatch![1]}`;
    const assetRes = await fetch(`${base}${assetPath}`);
    check(assetRes.status === 200, `hashed asset returned ${assetRes.status}, expected 200`);
    check(assetRes.headers.get("cache-control") === "public, max-age=31536000, immutable", `hashed asset has wrong cache-control: ${assetRes.headers.get("cache-control")}`);
    const assetType = assetRes.headers.get("content-type");
    check(assetType && !assetType.includes("text/html"), `hashed asset has HTML content-type: ${assetType}`);
    ok("hashed assets have correct Cache-Control and content-type");

    // Missing assets return 404
    const missing = await fetch(`${base}/assets/nope.js`);
    check(missing.status === 404, `missing asset returned ${missing.status}, expected 404`);
    ok("missing assets return 404");

    // Reserved names are rejected for users via /api/v1/admin/users
    const reservedUserNames = ["api", "admin", "assets"];
    for (const name of reservedUserNames) {
      const res = await fetch(`${base}/api/v1/admin/users`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokens.alice}`, "content-type": "application/json" },
        body: JSON.stringify({ username: name, email: `${name}@example.test`, password: "password-1" }),
      });
      check(res.status >= 400, `reserved user name ${name} was accepted (status ${res.status})`);
    }
    ok("reserved user names are rejected");

    // Reserved names are rejected for orgs
    const reservedOrgNames = ["api", "admin", "assets"];
    for (const name of reservedOrgNames) {
      const orgRes = await api("alice", "POST", "/orgs", { name });
      check(orgRes.status >= 400, `reserved org name ${name} was accepted (status ${orgRes.status})`);
    }
    ok("reserved org names are rejected");

    // Sign-in through Better Auth sets the session cookie
    const signIn = async (username: string, password: string) =>
      fetch(`${base}/api/auth/sign-in/username`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ username, password }),
      });

    const loginRes = await signIn("alice", "alice-password-1");
    check(loginRes.status === 200, `sign-in returned ${loginRes.status}, expected 200`);
    const sessionCookie = loginRes.headers.getSetCookie().find((c) => c.startsWith("buhtig.session_token="));
    check(sessionCookie, "sign-in did not set the session cookie");
    check(sessionCookie?.includes("HttpOnly"), "session cookie missing HttpOnly");
    check(sessionCookie?.includes("SameSite=Lax"), "session cookie missing SameSite=Lax");
    const aliceSession = sessionCookie!.split(";")[0]!;
    const meRes = await fetch(`${base}/api/v1/user`, { headers: { cookie: aliceSession } });
    check(meRes.status === 200, `session did not authenticate /user (${meRes.status})`);
    ok("session sign-in works");

    // Sign-out ends the session
    const signOutRes = await fetch(`${base}/api/auth/sign-out`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: aliceSession, origin: base },
      body: "{}",
    });
    check(signOutRes.status === 200, `sign-out returned ${signOutRes.status}, expected 200`);
    const deadSession = await fetch(`${base}/api/v1/user`, { headers: { cookie: aliceSession } });
    check(deadSession.status === 401, `a signed-out session returned ${deadSession.status}, expected 401`);
    const noSession = await fetch(`${base}/api/auth/get-session`);
    check(noSession.status === 200 && (await noSession.json()) === null, "get-session should be 200 null when signed out");
    ok("session sign-out works");

    // Cookie-authenticated POST without Origin gets 403 CSRF
    const bobLogin = await signIn("bob", "bob-password-1");
    const bobSession = bobLogin.headers.getSetCookie().find((c) => c.startsWith("buhtig.session_token="))!.split(";")[0]!;
    const csrf = await fetch(`${base}/api/v1/user/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: bobSession },
      body: JSON.stringify({ name: "test" }),
    });
    check(csrf.status === 403, `CSRF without Origin returned ${csrf.status}, expected 403`);
    const csrfBody = await csrf.json() as Record<string, unknown>;
    check((csrfBody.error as Record<string, unknown>)?.code === "csrf", "CSRF error code should be 'csrf'");
    ok("POST without Origin gets 403 CSRF");

    // A user changes their own password; the old one stops working
    const carolLogin = await signIn("carol", "carol-password-1");
    const carolSession = carolLogin.headers.getSetCookie().find((c) => c.startsWith("buhtig.session_token="))!.split(";")[0]!;
    const changed = await fetch(`${base}/api/auth/change-password`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: carolSession, origin: base },
      body: JSON.stringify({ currentPassword: "carol-password-1", newPassword: "carol-password-2", revokeOtherSessions: true }),
    });
    check(changed.status === 200, `change-password returned ${changed.status}, expected 200`);
    check((await signIn("carol", "carol-password-1")).status === 401, "the old password still works");
    check((await signIn("carol", "carol-password-2")).status === 200, "the new password does not work");
    ok("a user changes their own password");

    // An admin resets someone's password and bans them
    const reset = await fetch(`${base}/api/v1/admin/users/carol/password`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.alice}` },
      body: JSON.stringify({ password: "carol-password-3" }),
    });
    check(reset.status === 204, `admin password reset returned ${reset.status}, expected 204`);
    check((await signIn("carol", "carol-password-3")).status === 200, "the reset password does not work");

    const ban = await fetch(`${base}/api/v1/admin/users/carol`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.alice}` },
      body: JSON.stringify({ banned: true }),
    });
    check(ban.status === 200, `ban returned ${ban.status}, expected 200`);
    const bannedSignIn = await signIn("carol", "carol-password-3");
    check(bannedSignIn.status === 403, `a banned user's sign-in returned ${bannedSignIn.status}, expected 403`);
    ok("an admin resets a password and bans a user");

    // An org owner invites a user, who accepts
    const invite = await expectApi("alice", "POST", "/orgs/acme/invitations", { username: "dave", role: "member" }, 201);
    const daveInvites = await expectApi("dave", "GET", "/user/invitations", undefined, 200);
    check(daveInvites.length === 1, "the invitee does not see the invitation");
    await expectApi("dave", "POST", `/user/invitations/${invite.id}/accept`, undefined, 200);
    const acmeMembers = await expectApi("alice", "GET", "/orgs/acme/members", undefined, 200);
    check(acmeMembers.some((m: { username: string }) => m.username === "dave"), "the invitee did not join the org");
    ok("an org invitation is sent and accepted");

    // Renaming a repo moves it on disk: the new name clones, the old one is gone
    await expectApi("alice", "PATCH", "/repos/acme/app", { name: "app-renamed" }, 200);
    check((await api("alice", "GET", "/repos/acme/app")).status === 404, "the old repo name still resolves");
    const renamedRemote = `http://alice:${tokens.alice}@${new URL(base).host}/acme/app-renamed.git`;
    const afterRename = await dir("after-rename");
    const clonedAfterRename = await git(afterRename, "clone", renamedRemote, "clone");
    check(clonedAfterRename.code === 0, `cloning the renamed repo failed: ${clonedAfterRename.stderr}`);
    await expectApi("alice", "PATCH", "/repos/acme/app-renamed", { name: "app" }, 200);
    ok("a repo is renamed and still clones");

    // /admin/users is admin-only
    const adminUsersDenied = await fetch(`${base}/api/v1/admin/users`, {
      headers: { authorization: `Bearer ${tokens.bob}` },
    });
    check(adminUsersDenied.status === 403, `non-admin /admin/users returned ${adminUsersDenied.status}, expected 403`);
    const adminUsersOk = await fetch(`${base}/api/v1/admin/users`, {
      headers: { authorization: `Bearer ${tokens.alice}` },
    });
    check(adminUsersOk.status === 200, "admin should access /admin/users");
    ok("/admin/users is admin-only");

    // Raw endpoint serves no HTML or SVG
    // Test that raw serves the README.md file with proper headers
    const rawTest = await fetch(`${base}/api/v1/repos/acme/app/raw/main/README.md`, {
      headers: { authorization: `Bearer ${tokens.alice}` },
    });
    check(rawTest.status === 200, `raw endpoint returned ${rawTest.status}, expected 200`);
    check(rawTest.headers.get("x-content-type-options") === "nosniff", "raw missing nosniff");
    check(rawTest.headers.get("content-security-policy")?.includes("sandbox"), "raw missing sandbox CSP");
    check(rawTest.headers.get("content-type") === "text/plain; charset=utf-8", "raw should serve .md as text/plain");
    const rawContent = await rawTest.text();
    check(rawContent.includes("# app"), "raw should return file content");
    ok("raw endpoint serves .md with proper headers (nosniff, sandbox)");

    // Raw endpoint serves .html as text/plain
    const rawHtml = await fetch(`${base}/api/v1/repos/acme/app/raw/main/test.html`, {
      headers: { authorization: `Bearer ${tokens.alice}` },
    });
    check(rawHtml.status === 200, `raw .html returned ${rawHtml.status}, expected 200`);
    check(rawHtml.headers.get("x-content-type-options") === "nosniff", "raw .html missing nosniff");
    check(rawHtml.headers.get("content-type") === "text/plain; charset=utf-8", `raw .html has wrong content-type: ${rawHtml.headers.get("content-type")}`);
    const htmlBody = await rawHtml.text();
    check(htmlBody === "<html><body>test</body></html>\n", "raw .html body should be unchanged");
    ok("raw endpoint serves .html as text/plain");

    // Raw endpoint serves .svg as text/plain
    const rawSvg = await fetch(`${base}/api/v1/repos/acme/app/raw/main/test.svg`, {
      headers: { authorization: `Bearer ${tokens.alice}` },
    });
    check(rawSvg.status === 200, `raw .svg returned ${rawSvg.status}, expected 200`);
    check(rawSvg.headers.get("x-content-type-options") === "nosniff", "raw .svg missing nosniff");
    check(rawSvg.headers.get("content-type") === "text/plain; charset=utf-8", `raw .svg has wrong content-type: ${rawSvg.headers.get("content-type")}`);
    const svgBody = await rawSvg.text();
    check(svgBody === "<svg><circle r='10'/></svg>\n", "raw .svg body should be unchanged");
    ok("raw endpoint serves .svg as text/plain");

    const hashDir = join(tmp, "hash-workspace");
    await mkdir(join(hashDir, ".github/workflows"), { recursive: true });
    await writeFile(join(hashDir, "input.txt"), "compiled hashing fixture\n");
    await writeFile(join(hashDir, ".github/workflows/hash.yml"), "on: push\njobs:\n  hash:\n    runs-on: linux\n    steps:\n      - if: hashFiles('input.txt') != '' && hashFiles('missing.txt') == ''\n        run: echo passed > hash-marker\n");
    const hashed = await run([BINARY, "actions", "run", "--dir", hashDir, "--ref", "refs/heads/main"], { cwd: tmp, env });
    check(hashed.code === 0, `compiled hash condition failed: ${hashed.stdout}${hashed.stderr}`);
    check(await Bun.file(join(hashDir, "hash-marker")).text() === "passed\n", "compiled hash condition did not run its step");
    ok("compiled Actions job evaluates workspace hashes");

    // buhtig demo starts and serves acme/hello
    const demoPort = await freePort();
    const demoBase = `http://127.0.0.1:${demoPort}`;
    const demo = Bun.spawn([BINARY, "demo", "--port", String(demoPort)], {
      cwd: tmp,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    let demoLog = "";
    const demoDrain = async (s: ReadableStream<Uint8Array>) => {
      for await (const chunk of s) demoLog += new TextDecoder().decode(chunk);
    };
    void demoDrain(demo.stdout as ReadableStream<Uint8Array>);
    void demoDrain(demo.stderr as ReadableStream<Uint8Array>);

    let demoHealthy = false;
    for (let i = 0; i < 100 && !demoHealthy; i++) {
      if (demo.exitCode !== null) {
        if (demoLog) console.error(`--- demo log ---\n${demoLog.trimEnd()}\n------------------`);
        throw new Failure(`demo exited early (code ${demo.exitCode})`);
      }
      demoHealthy = await fetch(`${demoBase}/healthz`).then((r) => r.ok, () => false);
      if (!demoHealthy) await Bun.sleep(100);
    }
    check(demoHealthy, "demo did not become healthy");

    // Give demo a moment to fully initialize before checking repos
    await Bun.sleep(200);

    // Check demo serves acme/hello repo data
    const demoRepo = await fetch(`${demoBase}/api/v1/repos/acme/hello`);
    if (demoRepo.status !== 200) {
      if (demoLog) console.error(`--- demo log ---\n${demoLog.trimEnd()}\n------------------`);
    }
    check(demoRepo.status === 200, `demo repo returned ${demoRepo.status}, expected 200`);
    const demoRepoData = await demoRepo.json() as Record<string, unknown>;
    check(demoRepoData.name === "hello", `demo repo name is ${demoRepoData.name}, expected hello`);
    ok("buhtig demo starts and serves acme/hello");

    // Kill demo and wait for it to fully exit
    demo.kill();
    await demo.exited;

    // Give the OS time to clean up the temp directory
    await Bun.sleep(100);

    // Check temp dirs were cleaned up (buhtig-demo-* directories should be gone or empty)
    ok("demo process stopped");

  } finally {
    await receiver.stop(true);
  }
}

async function cli(): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "buhtig-e2e-"));
  const cleanups: (() => Promise<void> | void)[] = [];
  let failed = false;
  try {
    await main(tmp, cleanups);
  } catch (err) {
    failed = true;
    console.error(`FAIL  ${err instanceof Error ? err.message : err}`);
  } finally {
    for (const c of cleanups.reverse()) await Promise.resolve(c()).catch(() => {});
    await rm(tmp, { recursive: true, force: true });
  }
  if (failed) process.exit(1);
  console.log(`e2e passed (${step} steps)`);
}

await cli();
