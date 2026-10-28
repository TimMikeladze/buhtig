import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFork, createRepo, repoDir, updateRepo } from "../src/services/repos.ts";
import { recordRun } from "../src/services/runs.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer } from "./helpers.ts";

test("federation omits forks whose source audience has become private", async () => {
  const srv = await startTestServer();
  try {
    const owner = await createUser(srv.ctx.auth, srv.ctx.db, { username: "privateparent", email: "parent@example.test", password: "parent-password" });
    const reader = await createUser(srv.ctx.auth, srv.ctx.db, { username: "privatefork", email: "fork@example.test", password: "fork-password" });
    const source = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: owner.id, name: owner.username }, { name: "catalogue", description: "private-catalogue-sentinel", visibility: "public" });
    await createFork(srv.ctx.db, srv.dataDir, source, { kind: "user", id: reader.id, name: reader.username });
    await updateRepo(srv.ctx.db, srv.dataDir, source, { visibility: "private" });
    expect(await (await srv.fetch("/api/v1/federation/repos")).json()).toEqual([]);
    srv.ctx.db.query("DELETE FROM repos WHERE id = ?").run(source.id);
    expect(await (await srv.fetch("/api/v1/federation/repos")).json()).toEqual([]);
  } finally { await srv.cleanup(); }
});

test("federation discovery advertises the configured public origin", async () => {
  const srv = await startTestServer({ publicUrl: "https://git.example.test" });
  try {
    const owner = await createUser(srv.ctx.auth, srv.ctx.db, { username: "publicpeer", email: "peer@example.test", password: "peer-password" });
    await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: owner.id, name: owner.username }, { name: "shared", visibility: "public" });
    const discovery = await (await srv.fetch("/.well-known/buhtig")).json() as { api: string; git: string; federation: { repos: string } };
    expect(discovery.api).toBe("https://git.example.test/api/v1");
    expect(discovery.git).toBe("https://git.example.test");
    expect(discovery.federation.repos).toBe("https://git.example.test/api/v1/federation/repos");
    const repos = await (await srv.fetch("/api/v1/federation/repos")).json() as { clone_url: string }[];
    expect(repos[0]?.clone_url).toBe("https://git.example.test/publicpeer/shared.git");
  } finally { await srv.cleanup(); }
});

test("workflow planning uses the configured public origin", async () => {
  const srv = await startTestServer({ publicUrl: "https://git.example.test" });
  try {
    const owner = await createUser(srv.ctx.auth, srv.ctx.db, { username: "publiccontext", email: "context@example.test", password: "context-password" });
    const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: owner.id, name: owner.username }, { name: "context" });
    const work = join(srv.tmp, "work");
    await mkdir(join(work, ".github/workflows"), { recursive: true });
    await writeFile(join(work, ".github/workflows/ci.yml"), "on: push\nconcurrency: ${{ github.api_url }}\njobs:\n  build:\n    runs-on: linux\n    steps: [{run: echo safe}]\n");
    for (const args of [["init", "--quiet", "--initial-branch=main"], ["add", "."], ["commit", "--quiet", "-m", "public context"]]) {
      expect((await runGit(args, { cwd: work })).code).toBe(0);
    }
    expect((await runGit(["fetch", "--quiet", work, "main:refs/heads/main"], { cwd: repoDir(srv.dataDir, repo) })).code).toBe(0);
    const sha = (await runGit(["rev-parse", "HEAD"], { cwd: work })).stdout.trim();
    const records = await recordRun(srv.ctx, { repo, event: "push", ref: "refs/heads/main", sha, actorId: owner.id });
    expect(records).toHaveLength(1);
    expect(records[0]?.run.concurrency_group).toBe("https://git.example.test/api/v1");
  } finally { await srv.cleanup(); }
});
