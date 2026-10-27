import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePushCommands, protocolEnv, protocolVersion } from "../src/git/http.ts";
import { onPush, type PushEvent } from "../src/services/pushes.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
const pushes: PushEvent[] = [];
let stopListening: () => void;

const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" });
async function api(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, { method, headers: as(who), body: body === undefined ? undefined : JSON.stringify(body) });
}
/** Remote URL with credentials embedded; `who` null is anonymous. */
const remote = (path: string, who: string | null) => {
  const u = new URL(`${srv.url}/${path}`);
  if (who) {
    u.username = who;
    u.password = tokens[who]!;
  }
  return u.toString();
};
const sh = (args: string[], cwd: string, env: Record<string, string> = {}) => runGit(args, { cwd, env });
async function ok(args: string[], cwd: string, env: Record<string, string> = {}) {
  const r = await sh(args, cwd, env);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

/** A working clone with one commit on main. */
async function makeWork(name: string, file = "hello.txt", content = "hello\n"): Promise<string> {
  const dir = join(srv.tmp, name);
  await mkdir(dir, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"], dir);
  await writeFile(join(dir, file), content);
  await ok(["add", "."], dir);
  await ok(["commit", "--quiet", "-m", "first"], dir, IDENT);
  return dir;
}

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "rita", "wes", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  stopListening = onPush((_ctx, e) => void pushes.push(e));
  expect((await api("olivia", "POST", "/orgs", { name: "acme" })).status).toBe(201);
  const team = (await (await api("olivia", "POST", "/orgs/acme/teams", { name: "eng" })).json()) as { id: number };
  await api("olivia", "PUT", `/teams/${team.id}/members/rita`);
  expect((await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" })).status).toBe(201);
  await api("olivia", "PUT", `/teams/${team.id}/repos/acme/widgets`, { permission: "read" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
});
afterAll(async () => {
  stopListening();
  await srv.cleanup();
});

describe("push and clone over smart HTTP", () => {
  let work: string;

  test("a signed-in writer pushes a commit; the ref update is recorded", async () => {
    work = await makeWork("work");
    const res = await sh(["push", remote("acme/widgets.git", "olivia"), "main"], work);
    expect(res.code).toBe(0);
    expect(pushes).toHaveLength(1);
    const head = await ok(["rev-parse", "HEAD"], work);
    expect(pushes[0]).toMatchObject({
      repo: { owner: "acme", name: "widgets" },
      pusher: { username: "olivia" },
      updates: [{ ref: "refs/heads/main", old: null, new: head }],
    });
    const server = await ok(["--git-dir", repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!), "rev-parse", "refs/heads/main"], srv.tmp);
    expect(server).toBe(head);
  });

  test("clone with protocol v2 gets the commit back", async () => {
    const dest = join(srv.tmp, "clone-v2");
    const res = await sh(["-c", "protocol.version=2", "clone", "--quiet", remote("acme/widgets.git", "olivia"), dest], srv.tmp, { GIT_TRACE_PACKET: "1" });
    expect(res.code).toBe(0);
    expect(res.stderr).toContain("version 2");
    expect(res.stderr).toContain("ls-refs");
    expect(await Bun.file(join(dest, "hello.txt")).text()).toBe("hello\n");
    expect(await ok(["rev-parse", "HEAD"], dest)).toBe(await ok(["rev-parse", "HEAD"], work));
  });

  test("clone with protocol v0 works too, and a second push records old and new", async () => {
    const dest = join(srv.tmp, "clone-v0");
    expect((await sh(["-c", "protocol.version=0", "clone", "--quiet", remote("acme/widgets.git", "wes"), dest], srv.tmp)).code).toBe(0);
    await writeFile(join(dest, "more.txt"), "more\n");
    await ok(["add", "."], dest);
    const before = await ok(["rev-parse", "HEAD"], dest);
    await ok(["commit", "--quiet", "-m", "second"], dest, IDENT);
    const push = await sh(["push", "--quiet", "origin", "main"], dest);
    expect(push.code).toBe(0);
    const last = pushes[pushes.length - 1]!;
    expect(last.pusher.username).toBe("wes");
    expect(last.updates).toEqual([{ ref: "refs/heads/main", old: before, new: await ok(["rev-parse", "HEAD"], dest) }]);
    // Branch creation and deletion are ref updates as well.
    expect((await sh(["push", "--quiet", "origin", "main:refs/heads/topic"], dest)).code).toBe(0);
    expect(pushes[pushes.length - 1]!.updates[0]).toMatchObject({ ref: "refs/heads/topic", old: null });
    expect((await sh(["push", "--quiet", "origin", ":refs/heads/topic"], dest)).code).toBe(0);
    expect(pushes[pushes.length - 1]!.updates[0]).toMatchObject({ ref: "refs/heads/topic", new: null });
  });

  test("a user password works for git basic auth", async () => {
    const u = new URL(`${srv.url}/acme/widgets.git`);
    u.username = "olivia";
    u.password = "password-olivia";
    const dest = join(srv.tmp, "clone-pw");
    expect((await sh(["clone", "--quiet", u.toString(), dest], srv.tmp)).code).toBe(0);
  });

  test("a gzip-compressed upload-pack request is understood", async () => {
    const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, "0") + s;
    const body = Bun.gzipSync(new TextEncoder().encode(pkt("command=ls-refs\n") + pkt("object-format=sha1\n") + "0001" + pkt("peel\n") + pkt("ref-prefix refs/heads/\n") + "0000"));
    const res = await srv.fetch("/acme/widgets.git/git-upload-pack", {
      method: "POST",
      headers: {
        authorization: "Basic " + btoa(`olivia:${tokens.olivia}`),
        "content-type": "application/x-git-upload-pack-request",
        "content-encoding": "gzip",
        "git-protocol": "version=2",
      },
      body,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-git-upload-pack-result");
    expect(await res.text()).toContain("refs/heads/main");
  });
});

describe("advertisement", () => {
  test("v0 has the service preamble, v2 does not", async () => {
    const auth = { authorization: "Basic " + btoa(`olivia:${tokens.olivia}`) };
    const v0 = await srv.fetch("/acme/widgets.git/info/refs?service=git-upload-pack", { headers: auth });
    expect(v0.status).toBe(200);
    expect(v0.headers.get("content-type")).toBe("application/x-git-upload-pack-advertisement");
    expect(await v0.text()).toStartWith("001e# service=git-upload-pack\n0000");
    const v2 = await srv.fetch("/acme/widgets.git/info/refs?service=git-upload-pack", { headers: { ...auth, "git-protocol": "version=2" } });
    expect(await v2.text()).toStartWith("000eversion 2\n");
    const push = await srv.fetch("/acme/widgets.git/info/refs?service=git-receive-pack", { headers: { ...auth, "git-protocol": "version=2" } });
    expect(await push.text()).toStartWith("001f# service=git-receive-pack\n0000");
  });

  test("the dumb protocol is refused", async () => {
    const res = await srv.fetch("/acme/widgets.git/info/refs", { headers: { authorization: "Basic " + btoa(`olivia:${tokens.olivia}`) } });
    expect(res.status).toBe(403);
  });
});

describe("who may push and clone", () => {
  test("anonymous clients are challenged for credentials, and refused a push", async () => {
    const res = await srv.fetch("/acme/widgets.git/info/refs?service=git-receive-pack");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Basic realm="buhtig"');
    // A private repo and a missing one look the same to anonymous callers.
    expect((await srv.fetch("/acme/nothing.git/info/refs?service=git-upload-pack")).status).toBe(401);

    const count = pushes.length;
    const work = await makeWork("anon-work", "a.txt", "a\n");
    const push = await sh(["push", remote("acme/widgets.git", null), "main:refs/heads/anon"], work);
    expect(push.code).not.toBe(0);
    expect(pushes.length).toBe(count);
    const clone = await sh(["clone", "--quiet", remote("acme/widgets.git", null), join(srv.tmp, "anon-clone")], srv.tmp);
    expect(clone.code).not.toBe(0);
  });

  test("a read-only team member can clone but is refused a push", async () => {
    const dest = join(srv.tmp, "rita-clone");
    expect((await sh(["clone", "--quiet", remote("acme/widgets.git", "rita"), dest], srv.tmp)).code).toBe(0);
    await writeFile(join(dest, "rita.txt"), "x\n");
    await ok(["add", "."], dest);
    await ok(["commit", "--quiet", "-m", "rita"], dest, IDENT);
    const count = pushes.length;
    const push = await sh(["push", "origin", "main"], dest);
    expect(push.code).not.toBe(0);
    expect(push.stderr).toContain("403");
    expect(pushes.length).toBe(count);
    const raw = await srv.fetch("/acme/widgets.git/info/refs?service=git-receive-pack", { headers: { authorization: "Basic " + btoa(`rita:${tokens.rita}`) } });
    expect(raw.status).toBe(403);
    const upload = await srv.fetch("/acme/widgets.git/info/refs?service=git-upload-pack", { headers: { authorization: "Basic " + btoa(`rita:${tokens.rita}`) } });
    expect(upload.status).toBe(200);
  });

  test("a signed-in outsider gets 404 for a private repo, and bad credentials 401", async () => {
    const basic = (u: string, p: string) => ({ authorization: "Basic " + btoa(`${u}:${p}`) });
    for (const service of ["git-upload-pack", "git-receive-pack"]) {
      const res = await srv.fetch(`/acme/widgets.git/info/refs?service=${service}`, { headers: basic("outsider", tokens.outsider!) });
      expect(res.status).toBe(404);
    }
    const missing = await srv.fetch("/acme/nothing.git/info/refs?service=git-upload-pack", { headers: basic("outsider", tokens.outsider!) });
    expect(missing.status).toBe(404);
    const post = await srv.fetch("/acme/widgets.git/git-receive-pack", {
      method: "POST",
      headers: { ...basic("outsider", tokens.outsider!), "content-type": "application/x-git-receive-pack-request" },
      body: "0000",
    });
    expect(post.status).toBe(404);
    const bad = await srv.fetch("/acme/widgets.git/info/refs?service=git-upload-pack", { headers: basic("olivia", "wrong") });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toBe('Basic realm="buhtig"');
    // A token belongs to its user only.
    expect((await srv.fetch("/acme/widgets.git/info/refs?service=git-upload-pack", { headers: basic("rita", tokens.olivia!) })).status).toBe(401);
  });

  test("a public repo can be cloned anonymously but not pushed to", async () => {
    expect((await api("olivia", "POST", "/user/repos", { name: "open", visibility: "public" })).status).toBe(201);
    const work = await makeWork("open-work", "o.txt", "o\n");
    expect((await sh(["push", "--quiet", remote("olivia/open.git", "olivia"), "main"], work)).code).toBe(0);
    const dest = join(srv.tmp, "open-clone");
    expect((await sh(["clone", "--quiet", remote("olivia/open.git", null), dest], srv.tmp)).code).toBe(0);
    expect(await Bun.file(join(dest, "o.txt")).text()).toBe("o\n");
    const count = pushes.length;
    const push = await sh(["push", remote("olivia/open.git", null), "main:refs/heads/x"], work);
    expect(push.code).not.toBe(0);
    expect(pushes.length).toBe(count);
  });

  test("path tricks are not found", async () => {
    for (const path of ["/..%2F..%2Fetc.git/info/refs", "/acme/..%2Fwidgets.git/info/refs", "/acme/widgets/info/refs"]) {
      const res = await srv.fetch(`${path}?service=git-upload-pack`, { headers: { authorization: "Basic " + btoa(`olivia:${tokens.olivia}`) } });
      expect([401, 404]).toContain(res.status);
    }
  });
});

describe("helpers", () => {
  test("protocol header handling", () => {
    expect(protocolVersion("version=2")).toBe(2);
    expect(protocolVersion("version=1:object-format=sha256")).toBe(1);
    expect(protocolVersion(null)).toBe(0);
    expect(protocolEnv("git-upload-pack", "version=2")).toBe("version=2");
    expect(protocolEnv("git-receive-pack", "version=2")).toBeNull();
    expect(protocolEnv("git-upload-pack", "version=2\nX=1")).toBeNull();
  });

  test("parsePushCommands reads commands up to the flush packet", () => {
    const a = "1".repeat(40);
    const b = "2".repeat(40);
    const line = `${"0".repeat(40)} ${a} refs/heads/main\0report-status side-band-64k\n`;
    const line2 = `${a} ${b} refs/heads/dev\n`;
    const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, "0") + s;
    const data = new TextEncoder().encode(pkt(line) + pkt(line2) + "0000PACK");
    expect(parsePushCommands(data)).toEqual({
      done: true,
      commands: [
        { old: "0".repeat(40), new: a, ref: "refs/heads/main" },
        { old: a, new: b, ref: "refs/heads/dev" },
      ],
    });
    expect(parsePushCommands(data.subarray(0, 30)).done).toBe(false);
  });
});
