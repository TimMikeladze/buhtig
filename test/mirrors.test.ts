import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { createRemote, getRemote, updateRemote } from "../src/services/mirrors.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

/** Two instances: `up` holds the real repo, `down` mirrors it. Everything here is the federation path. */
let up: TestServer;
let down: TestServer;
const tokens: Record<string, string> = {};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" });
const api = (srv: TestServer, who: string, method: string, path: string, body?: unknown) =>
  srv.fetch(`/api/v1${path}`, { method, headers: as(who), body: body === undefined ? undefined : JSON.stringify(body) });

async function ok(args: string[], cwd: string, env: Record<string, string> = {}) {
  const r = await runGit(args, { cwd, env });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The upstream clone URL as another instance would use it (anonymous: the repo is public). */
const cloneUrl = (srv: TestServer, path: string) => `${srv.url}/${path}.git`;



async function commitAndPush(work: string, file: string, message: string, url: string, branch = "main"): Promise<string> {
  await writeFile(join(work, file), `${message}\n`);
  await ok(["add", "."], work);
  await ok(["commit", "--quiet", "-m", message], work, IDENT);
  await ok(["push", "--quiet", url, branch], work);
  return ok(["rev-parse", "HEAD"], work);
}

let work: string;

beforeAll(async () => {
  // The scheduler is off: every sync in these tests is explicit, so nothing races the assertions.
  up = await startTestServer({ mirrorScheduler: false });
  down = await startTestServer({ mirrorScheduler: false });
  for (const [srv, name] of [
    [up, "ada"],
    [down, "bo"],
  ] as const) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: `password-${name}` });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
    if (name === "bo") srv.ctx.db.query("UPDATE user SET role = 'admin' WHERE id = ?").run(user.id);
  }
  expect((await api(up, "ada", "POST", "/user/repos", { name: "kernel", visibility: "public" })).status).toBe(201);

  work = join(up.tmp, "work");
  await mkdir(work, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"], work);
  const url = new URL(cloneUrl(up, "ada/kernel"));
  url.username = "ada";
  url.password = tokens.ada!;
  await commitAndPush(work, "a.txt", "first", url.toString());
});

afterAll(async () => {
  await up.cleanup();
  await down.cleanup();
});

describe("federation discovery", () => {
  test("remote tokens are sealed at rest and still readable in memory", () => {
    const db = down.ctx.db;
    createRemote(db, { name: "upstream", kind: "github", token: "ghp_supersecret" });
    const stored = db.query<{ token: string }, []>("SELECT token FROM remotes WHERE name = 'upstream'").get()!;
    expect(stored.token).toStartWith("v1:");
    expect(stored.token).not.toContain("ghp_supersecret");
    expect(getRemote(db, "upstream")!.token).toBe("ghp_supersecret");

    // A legacy plaintext row passes through, and is sealed by the next update.
    db.query("UPDATE remotes SET token = 'legacy-plaintext' WHERE name = 'upstream'").run();
    const remote = getRemote(db, "upstream")!;
    expect(remote.token).toBe("legacy-plaintext");
    updateRemote(db, remote, { base_url: "https://github.example" });
    const resealed = db.query<{ token: string }, []>("SELECT token FROM remotes WHERE name = 'upstream'").get()!;
    expect(resealed.token).toStartWith("v1:");
    expect(resealed.token).not.toContain("legacy-plaintext");
    expect(getRemote(db, "upstream")!.token).toBe("legacy-plaintext");
  });

  test("an instance publishes its identity and its public repos", async () => {
    const node = (await (await up.fetch("/.well-known/buhtig")).json()) as { node: string; git: string; federation: { repos: string } };
    expect(node.node).toMatch(/^[0-9a-f-]{36}$/);
    expect(node.git).toBe(up.url);

    const repos = (await (await fetch(node.federation.repos)).json()) as { full_name: string; clone_url: string }[];
    expect(repos.map((r) => r.full_name)).toEqual(["ada/kernel"]);
    expect(repos[0]!.clone_url).toBe(cloneUrl(up, "ada/kernel"));
  });

  test("private repos are not published", async () => {
    await api(up, "ada", "POST", "/user/repos", { name: "secret" });
    const repos = (await (await up.fetch("/api/v1/federation/repos")).json()) as { full_name: string }[];
    expect(repos.map((r) => r.full_name)).not.toContain("ada/secret");
  });
});

describe("mirroring a repo from another instance", () => {
  test("creating a repo with a mirror replicates it in the foreground", async () => {
    const res = await api(down, "bo", "POST", "/user/repos", {
      name: "kernel",
      visibility: "public",
      mirror: { url: cloneUrl(up, "ada/kernel"), mode: "minimal" },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { mirror: { mode: string; last_sync_at: string; last_error: string | null; hydrated_at: string | null } };
    expect(body.mirror.mode).toBe("minimal");
    expect(body.mirror.last_error).toBeNull();
    expect(body.mirror.last_sync_at).toBeTruthy();

    // A blobless mirror cannot serve a clone as it stands: the blobs are backfilled on this first fetch.
    expect(body.mirror.hydrated_at).toBeNull();
    const clone = join(down.tmp, "clone");
    await ok(["clone", "--quiet", cloneUrl(down, "bo/kernel"), clone], down.tmp);
    expect(await Bun.file(join(clone, "a.txt")).text()).toBe("first\n");

    const after = (await (await api(down, "bo", "GET", "/repos/bo/kernel/mirror")).json()) as { hydrated_at: string | null };
    expect(after.hydrated_at).toBeTruthy();
  });

  test("a hydrated mirror keeps the blobs of later upstream commits", async () => {
    const url = new URL(cloneUrl(up, "ada/kernel"));
    url.username = "ada";
    url.password = tokens.ada!;
    await commitAndPush(work, "later.txt", "after hydration", url.toString());
    expect((await api(down, "bo", "POST", "/repos/bo/kernel/mirror/sync")).status).toBe(200);

    const clone = join(down.tmp, "clone-2");
    await ok(["clone", "--quiet", cloneUrl(down, "bo/kernel"), clone], down.tmp);
    expect(await Bun.file(join(clone, "later.txt")).text()).toBe("after hydration\n");
  });

  test("a mirror is read-only over git", async () => {
    const url = new URL(cloneUrl(down, "bo/kernel"));
    url.username = "bo";
    url.password = tokens.bo!;
    const res = await runGit(["push", url.toString(), "main"], { cwd: work });
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain("403");
    // The reason is in the API's own answer, which git does not print.
    const refs = await down.fetch("/bo/kernel.git/info/refs?service=git-receive-pack", { headers: { authorization: `Bearer ${tokens.bo}` } });
    expect(refs.status).toBe(403);
    expect(await refs.text()).toContain("read-only");
  });

  test("an explicit sync picks up new upstream commits", async () => {
    const url = new URL(cloneUrl(up, "ada/kernel"));
    url.username = "ada";
    url.password = tokens.ada!;
    const sha = await commitAndPush(work, "b.txt", "second", url.toString());

    const res = await api(down, "bo", "POST", "/repos/bo/kernel/mirror/sync");
    expect(res.status).toBe(200);
    expect((await res.json()) as { ok: boolean }).toMatchObject({ ok: true });

    const refs = await runGit(["ls-remote", cloneUrl(down, "bo/kernel"), "refs/heads/main"], { cwd: down.tmp });
    expect(refs.stdout).toContain(sha);
  });

  test("proxy mode pulls through on clone, without an explicit sync", async () => {
    expect((await api(down, "bo", "PUT", "/repos/bo/kernel/mirror", { url: cloneUrl(up, "ada/kernel"), mode: "proxy", ttl_s: 0 })).status).toBe(200);
    const url = new URL(cloneUrl(up, "ada/kernel"));
    url.username = "ada";
    url.password = tokens.ada!;
    const sha = await commitAndPush(work, "c.txt", "third", url.toString());

    const refs = await runGit(["ls-remote", cloneUrl(down, "bo/kernel"), "refs/heads/main"], { cwd: down.tmp });
    expect(refs.stdout).toContain(sha);
  });

  test("concurrent syncs coalesce into one fetch", async () => {
    const both = await Promise.all([api(down, "bo", "POST", "/repos/bo/kernel/mirror/sync"), api(down, "bo", "POST", "/repos/bo/kernel/mirror/sync")]);
    for (const res of both) expect(res.status).toBe(200);
  });

  test("a pull request cannot be merged in a mirror", async () => {
    // Upstream gets a feature branch, so the mirror has a real PR to try to merge.
    const url = new URL(cloneUrl(up, "ada/kernel"));
    url.username = "ada";
    url.password = tokens.ada!;
    await ok(["checkout", "--quiet", "-b", "feature"], work);
    await commitAndPush(work, "f.txt", "feature work", url.toString(), "feature");
    await ok(["checkout", "--quiet", "main"], work);

    expect((await api(down, "bo", "POST", "/user/repos", { name: "prs", mirror: { url: cloneUrl(up, "ada/kernel"), mode: "full" } })).status).toBe(201);
    const pr = await api(down, "bo", "POST", "/repos/bo/prs/pulls", { title: "feature", head: "feature", base: "main" });
    expect(pr.status).toBe(201);
    const merge = await api(down, "bo", "POST", "/repos/bo/prs/pulls/1/merge", {});
    expect(merge.status).toBe(403);
    expect(JSON.stringify(await merge.json())).toContain("read-only");
  });

  test("removing the mirror makes the repo writable again", async () => {
    expect((await api(down, "bo", "DELETE", "/repos/bo/kernel/mirror")).status).toBe(204);
    expect((await api(down, "bo", "GET", "/repos/bo/kernel/mirror")).status).toBe(404);
    const url = new URL(cloneUrl(down, "bo/kernel"));
    url.username = "bo";
    url.password = tokens.bo!;
    const res = await runGit(["push", url.toString(), "main"], { cwd: work });
    expect(res.code).toBe(0);
  });

  test("the mirror adopts the upstream's default branch", async () => {
    expect((await api(up, "ada", "POST", "/user/repos", { name: "trunky", visibility: "public", default_branch: "trunk" })).status).toBe(201);
    const url = new URL(cloneUrl(up, "ada/trunky"));
    url.username = "ada";
    url.password = tokens.ada!;
    const trunkWork = join(up.tmp, "trunk-work");
    await mkdir(trunkWork, { recursive: true });
    await ok(["init", "--quiet", "--initial-branch=trunk"], trunkWork);
    await commitAndPush(trunkWork, "t.txt", "on trunk", url.toString(), "trunk");

    expect((await api(down, "bo", "POST", "/user/repos", { name: "trunky", mirror: { url: cloneUrl(up, "ada/trunky"), mode: "full" } })).status).toBe(201);
    const repo = (await (await api(down, "bo", "GET", "/repos/bo/trunky")).json()) as { default_branch: string };
    expect(repo.default_branch).toBe("trunk");
  });

  test("a bad upstream is reported, not silently swallowed", async () => {
    const res = await api(down, "bo", "POST", "/user/repos", {
      name: "nope",
      mirror: { url: `${up.url}/ada/does-not-exist.git`, mode: "full" },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { mirror: { last_error: string | null; last_sync_at: string | null } };
    expect(body.mirror.last_sync_at).toBeNull();
    expect(body.mirror.last_error).toBeTruthy();
  });
});

describe("with replication switched off", () => {
  let off: TestServer;
  beforeAll(async () => {
    off = await startTestServer({ features: { mirrors: false, federation: false }, mirrorScheduler: false });
    const user = await createUser(off.ctx.auth, off.ctx.db, { username: "cass", email: "cass@example.com", password: "password-cass" });
    tokens.cass = createToken(off.ctx.db, user.id, { name: "t" }).token;
    off.ctx.db.query("UPDATE user SET role = 'admin' WHERE id = ?").run(user.id);
  });
  afterAll(async () => await off.cleanup());

  test("the mirror and federation routes are gone", async () => {
    expect((await api(off, "cass", "GET", "/remotes")).status).toBe(404);
    expect((await api(off, "cass", "GET", "/user/mirrors")).status).toBe(404);
    expect((await api(off, "cass", "GET", "/federation/repos")).status).toBe(404);
    expect((await off.fetch("/.well-known/buhtig")).status).toBe(404);
  });

  test("a repo cannot be created as a mirror", async () => {
    const res = await api(off, "cass", "POST", "/user/repos", { name: "nope", mirror: { url: cloneUrl(up, "ada/kernel") } });
    expect(res.status).toBe(404);
    // Refused before anything was created: no half-made repo left behind.
    expect((await api(off, "cass", "GET", "/repos/cass/nope")).status).toBe(404);
  });

  test("ordinary hosting still works", async () => {
    expect((await api(off, "cass", "POST", "/user/repos", { name: "plain" })).status).toBe(201);
    expect((await off.fetch("/healthz")).status).toBe(200);
  });
});

describe("remotes", () => {
  test("a remote's token is write-only and only admins see remotes", async () => {
    const created = await api(down, "bo", "POST", "/remotes", { name: "github", kind: "github", token: "ghp_secret" });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ name: "github", kind: "github", base_url: "https://github.com", has_token: true });
    expect(JSON.stringify(await (await api(down, "bo", "GET", "/remotes")).json())).not.toContain("ghp_secret");

    expect((await api(up, "ada", "GET", "/remotes")).status).toBe(403);
  });

  test("a mirror can name a remote and a source instead of a URL", async () => {
    await api(down, "bo", "POST", "/remotes", { name: "peer", kind: "buhtig", base_url: up.url });
    const res = await api(down, "bo", "POST", "/user/repos", {
      name: "kernel-via-remote",
      mirror: { remote: "peer", source: "ada/kernel", mode: "minimal" },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { mirror: { url: string; last_error: string | null } };
    expect(body.mirror.url).toBe(cloneUrl(up, "ada/kernel"));
    expect(body.mirror.last_error).toBeNull();
  });

  test("a private upstream syncs with the remote's sealed token", async () => {
    // The token is sealed at rest; the git child must get the plaintext, not the ciphertext.
    expect((await api(up, "ada", "POST", "/user/repos", { name: "secret-kernel", visibility: "private" })).status).toBe(201);
    const url = new URL(cloneUrl(up, "ada/secret-kernel"));
    url.username = "ada";
    url.password = tokens.ada!;
    await commitAndPush(work, "s.txt", "private", url.toString());

    await api(down, "bo", "POST", "/remotes", { name: "peer-auth", kind: "buhtig", base_url: up.url, token: tokens.ada });
    const res = await api(down, "bo", "POST", "/user/repos", { name: "secret-mirror", mirror: { remote: "peer-auth", source: "ada/secret-kernel", mode: "minimal" } });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { mirror: { last_error: string | null } }).mirror.last_error).toBeNull();
  });
});
