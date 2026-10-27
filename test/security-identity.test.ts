import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppEnv } from "../src/server.ts";
import { passwordAttempt } from "../src/auth/password-limit.ts";
import { handleError } from "../src/api/errors.ts";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openData } from "../src/db/index.ts";
import { getRepo, repoDir, createRepo, createFork } from "../src/services/repos.ts";
import { createToken } from "../src/services/tokens.ts";
import { ensureSearch } from "../src/services/search-index.ts";
import { createUser } from "../src/services/users.ts";
import { makeTempDir, signIn, startTestServer, type TestServer } from "./helpers.ts";

async function fixture(srv: TestServer, name: string) {
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.test`, password: "security-test-password" });
  const token = createToken(srv.ctx.db, user.id, { name: "security" }).token;
  const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name }, { name: "notes" });
  return { user, token, repo };
}

describe("immutable repository identity", () => {
  test("repository storage follows its immutable ID instead of display name or repo name", async () => {
    const srv = await startTestServer();
    try {
      const { user, repo } = await fixture(srv, "storageowner");
      const before = repoDir(srv.dataDir, repo);
      expect(before).toBe(join(srv.dataDir, "repos", ".by-id", `${repo.id}.git`));
      srv.ctx.db.query("UPDATE user SET displayUsername = ? WHERE id = ?").run("anotherowner", user.id);
      expect(repoDir(srv.dataDir, getRepo(srv.ctx.db, "storageowner", "notes")!)).toBe(before);
      expect(existsSync(before)).toBe(true);
    } finally { await srv.cleanup(); }
  });

  test("raw auth rejects independent usernames and org lifecycle mutations", async () => {
    const srv = await startTestServer();
    try {
      await fixture(srv, "identityowner");
      const cookie = await signIn(srv, "identityowner", "security-test-password");
      const post = (path: string, body: unknown) => srv.fetch(`/api/auth${path}`, { method: "POST", headers: { cookie, origin: srv.url, "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await post("/update-user", { displayUsername: "victimowner" })).status).toBe(400);
      expect((await post("/update-user", { username: "replacementowner" })).status).toBe(400);
      const form = await srv.fetch("/api/auth/update-user", { method: "POST", headers: { cookie, origin: srv.url, "content-type": "application/x-www-form-urlencoded+application/json" }, body: "displayUsername=victimowner" });
      expect(form.status).toBe(400);
      expect((await post("/update-user", { name: "New display name" })).status).toBe(200);
      for (const path of ["/organization/create", "/organization/update", "/organization/delete", "/admin/remove-user"]) {
        expect((await post(path, { name: "identityowner", slug: "identityowner", organizationId: "absent", userId: "absent" })).status).toBe(403);
      }
    } finally { await srv.cleanup(); }
  });

  test("reopening a legacy data directory migrates repositories once and preserves files", async () => {
    const tmp = await makeTempDir("buhtig-storage-migration-");
    const path = join(tmp, "buhtig.db");
    try {
      const { db, auth } = await openData(path);
      ensureSearch(db);
      const user = await createUser(auth, db, { username: "LegacyOwner", email: "legacy@example.test", password: "legacy-password" });
      const repo = await createRepo(db, tmp, { kind: "user", id: user.id, name: user.username }, { name: "notes" });
      const legacy = join(tmp, "repos", "LegacyOwner", "notes.git");
      await mkdir(join(legacy, ".."), { recursive: true });
      if (repoDir(tmp, repo) !== legacy) await rename(repoDir(tmp, repo), legacy);
      await writeFile(join(legacy, "migration-marker"), "preserved");
      db.query("DELETE FROM settings WHERE key = ?").run(`repo_storage:${repo.id}`);
      db.close();
      for (let i = 0; i < 2; i++) {
        const reopened = await openData(path);
        try {
          const target = join(tmp, "repos", ".by-id", `${repo.id}.git`);
          expect(await readFile(join(target, "migration-marker"), "utf8")).toBe("preserved");
          expect(existsSync(legacy)).toBe(false);
        } finally { reopened.db.close(); }
      }
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  test("legacy storage migration refuses a symlinked owner directory", async () => {
    const tmp = await makeTempDir("buhtig-storage-symlink-");
    const path = join(tmp, "buhtig.db");
    try {
      const { db, auth } = await openData(path);
      ensureSearch(db);
      const user = await createUser(auth, db, { username: "legacyuser", email: "legacyuser@example.test", password: "legacy-password" });
      const repo = await createRepo(db, tmp, { kind: "user", id: user.id, name: user.username }, { name: "notes" });
      const original = repoDir(tmp, repo);
      const outside = join(tmp, "outside");
      await mkdir(outside);
      await rename(original, join(outside, "notes.git"));
      await rm(join(tmp, "repos", "legacyuser"), { recursive: true, force: true });
      await symlink(outside, join(tmp, "repos", "legacyuser"));
      db.query("DELETE FROM settings WHERE key = ?").run(`repo_storage:${repo.id}`);
      db.close();
      let rejected = false;
      try { const reopened = await openData(path); reopened.db.close(); } catch { rejected = true; }
      expect(rejected).toBe(true);
      expect(existsSync(join(outside, "notes.git", "HEAD"))).toBe(true);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  test("migration resumes after the directory was moved but before the journal was completed", async () => {
    const tmp = await makeTempDir("buhtig-storage-resume-");
    const path = join(tmp, "buhtig.db");
    try {
      const { db, auth } = await openData(path);
      ensureSearch(db);
      const user = await createUser(auth, db, { username: "resumable", email: "resume@example.test", password: "legacy-password" });
      const repo = await createRepo(db, tmp, { kind: "user", id: user.id, name: user.username }, { name: "notes" });
      const target = repoDir(tmp, repo);
      const legacy = join(tmp, "repos", "resumable", "notes.git");
      await writeFile(join(target, "migration-marker"), "kept after restart");
      db.query("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ source: legacy }), `repo_storage:${repo.id}`);
      db.close();
      const reopened = await openData(path);
      try {
        expect(await readFile(join(target, "migration-marker"), "utf8")).toBe("kept after restart");
        expect(reopened.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(`repo_storage:${repo.id}`)?.value).toBe("ready");
      } finally { reopened.db.close(); }
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  test("ambiguous legacy display identities fail closed without moving or deleting files", async () => {
    const tmp = await makeTempDir("buhtig-storage-collision-");
    const path = join(tmp, "buhtig.db");
    try {
      const { db, auth } = await openData(path);
      ensureSearch(db);
      const user = await createUser(auth, db, { username: "ambiguous", email: "ambiguous@example.test", password: "legacy-password" });
      const repo = await createRepo(db, tmp, { kind: "user", id: user.id, name: user.username }, { name: "notes" });
      const legacy = join(tmp, "repos", "somebodyelse", "notes.git");
      await mkdir(join(legacy, ".."), { recursive: true });
      await rename(repoDir(tmp, repo), legacy);
      db.query("UPDATE user SET displayUsername = 'somebodyelse' WHERE id = ?").run(user.id);
      db.query("DELETE FROM settings WHERE key = ?").run(`repo_storage:${repo.id}`);
      db.close();
      let message = "";
      try { const reopened = await openData(path); reopened.db.close(); } catch (err) { message = String(err); }
      expect(message).toContain("ambiguous");
      expect(existsSync(join(legacy, "HEAD"))).toBe(true);
      expect(existsSync(join(tmp, "repos", ".by-id", `${repo.id}.git`))).toBe(false);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
});

describe("Git password authentication limits", () => {
  test("successful password checks refund only their own IP reservations", async () => {
    const srv = await startTestServer({ rateLimit: true });
    try {
      const app = new Hono<AppEnv>();
      app.use("*", async (c, next) => { c.set("ctx", srv.ctx); await next(); });
      app.onError(handleError);
      app.get("/success", (c) => { passwordAttempt(c, "successuser")(); return c.text("ok"); });
      app.get("/failure/:id", (c) => { passwordAttempt(c, `failure-${c.req.param("id")}`); return c.text("wrong password", 401); });
      for (let i = 0; i < 105; i++) expect((await app.request("/success")).status).toBe(200);
      for (let i = 0; i < 90; i++) expect((await app.request(`/failure/${i}`)).status).toBe(401);
      expect((await app.request("/success")).status).toBe(200);
      for (let i = 90; i < 100; i++) expect((await app.request(`/failure/${i}`)).status).toBe(401);
      expect((await app.request("/failure/next")).status).toBe(429);
    } finally { await srv.cleanup(); }
  });
  test("Git discovery and RPC share failed password limits while tokens keep working", async () => {
    const srv = await startTestServer({ rateLimit: true });
    try {
      const { token } = await fixture(srv, "gitlimited");
      let limited: Response | undefined;
      for (let i = 0; i < 12; i++) {
        const rpc = i % 2 === 1;
        const res = await srv.fetch(rpc ? "/gitlimited/notes.git/git-upload-pack" : "/gitlimited/notes.git/info/refs?service=git-upload-pack", { method: rpc ? "POST" : "GET", headers: { authorization: `Basic ${btoa("gitlimited:incorrect-password")}` } });
        if (res.status === 429) { limited = res; break; }
        expect(res.status).toBe(401);
      }
      expect(limited?.status).toBe(429);
      expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await srv.fetch("/gitlimited/notes.git/info/refs?service=git-upload-pack", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    } finally { await srv.cleanup(); }
  });
});


describe("interrupted repository creation", () => {
  for (const kind of ["create", "fork"] as const) {
    test(`${kind} prepares storage before committing a repository row`, async () => {
      const srv = await startTestServer();
      try {
        const source = kind === "fork" ? await fixture(srv, "sourceowner") : null;
        const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "newowner", email: "newowner@example.test", password: "newowner-password" });
        const owner = { kind: "user" as const, id: user.id, name: user.username };
        const pending = source ? createFork(srv.ctx.db, srv.dataDir, source.repo, owner) : createRepo(srv.ctx.db, srv.dataDir, owner, { name: "notes" });
        const duringPreparation = getRepo(srv.ctx.db, "newowner", "notes");
        const repo = await pending;
        expect(duringPreparation).toBeNull();
        expect(existsSync(join(repoDir(srv.dataDir, repo), "HEAD"))).toBe(true);
      } finally { await srv.cleanup(); }
    });

    for (const phase of ["prepared", "published"] as const) {
      test(`${kind} resumes a journaled ${phase} repository after interruption`, async () => {
        const tmp = await makeTempDir("buhtig-storage-publication-");
        const path = join(tmp, "buhtig.db");
        try {
          const { db, auth } = await openData(path);
          ensureSearch(db);
          const user = await createUser(auth, db, { username: "newowner", email: "newowner@example.test", password: "newowner-password" });
          const owner = { kind: "user" as const, id: user.id, name: user.username };
          let repo;
          if (kind === "fork") {
            const sourceUser = await createUser(auth, db, { username: "sourceowner", email: "sourceowner@example.test", password: "sourceowner-password" });
            const source = await createRepo(db, tmp, { kind: "user", id: sourceUser.id, name: sourceUser.username }, { name: "notes" });
            repo = await createFork(db, tmp, source, owner);
          } else repo = await createRepo(db, tmp, owner, { name: "notes" });
          const target = repoDir(tmp, repo);
          const stage = crypto.randomUUID();
          const staging = join(tmp, "repos", ".by-id", ".staging", `${stage}.git`);
          await mkdir(join(staging, ".."), { recursive: true });
          await writeFile(join(target, "publication-marker"), `${kind} contents`);
          if (phase === "prepared") await rename(target, staging);
          db.query("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ stage }), `repo_storage:${repo.id}`);
          db.close();
          for (let i = 0; i < 2; i++) {
            const reopened = await openData(path);
            try {
              expect(await readFile(join(target, "publication-marker"), "utf8")).toBe(`${kind} contents`);
              expect(existsSync(join(target, "HEAD"))).toBe(true);
              expect(existsSync(staging)).toBe(false);
              expect(reopened.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(`repo_storage:${repo.id}`)?.value).toBe("ready");
            } finally { reopened.db.close(); }
          }
        } finally { await rm(tmp, { recursive: true, force: true }); }
      });
    }
  }

  test("precommit staging directories are retained without adopting them or preventing startup", async () => {
    const tmp = await makeTempDir("buhtig-storage-orphan-");
    const path = join(tmp, "buhtig.db");
    try {
      const { db } = await openData(path);
      const staging = join(tmp, "repos", ".by-id", ".staging", `${crypto.randomUUID()}.git`);
      await mkdir(staging, { recursive: true });
      await writeFile(join(staging, "partial-marker"), "not committed");
      db.close();
      const reopened = await openData(path);
      try {
        expect(reopened.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM repos").get()?.n).toBe(0);
        expect(await readFile(join(staging, "partial-marker"), "utf8")).toBe("not committed");
      } finally { reopened.db.close(); }
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  test("publication collisions preserve both staged data and the unknown target", async () => {
    const tmp = await makeTempDir("buhtig-storage-publication-collision-");
    const path = join(tmp, "buhtig.db");
    try {
      const { db, auth } = await openData(path);
      ensureSearch(db);
      const user = await createUser(auth, db, { username: "newowner", email: "newowner@example.test", password: "newowner-password" });
      const repo = await createRepo(db, tmp, { kind: "user", id: user.id, name: user.username }, { name: "notes" });
      const target = repoDir(tmp, repo);
      const stage = crypto.randomUUID();
      const staging = join(tmp, "repos", ".by-id", ".staging", `${stage}.git`);
      await mkdir(staging, { recursive: true });
      await writeFile(join(staging, "staged-marker"), "keep staged");
      await writeFile(join(target, "unknown-marker"), "keep target");
      db.query("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ stage }), `repo_storage:${repo.id}`);
      db.close();
      await expect(openData(path)).rejects.toThrow("both staged and immutable storage exist");
      expect(await readFile(join(staging, "staged-marker"), "utf8")).toBe("keep staged");
      expect(await readFile(join(target, "unknown-marker"), "utf8")).toBe("keep target");
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
});
