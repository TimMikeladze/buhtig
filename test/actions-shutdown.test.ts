import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as workflows from "../src/actions/workflows.ts";
import { gitOk } from "../src/git/exec.ts";
import { events } from "../src/services/events.ts";
import { createRepo, repoDir } from "../src/services/repos.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer } from "./helpers.ts";

test("shutdown waits for accepted workflow events to be recorded before closing the database", async () => {
  const srv = await startTestServer();
  let stopping: Promise<void> | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const reading = new Promise<void>((resolve) => { entered = resolve; });
  const original = workflows.loadWorkflowsFromCommit;
  const load = spyOn(workflows, "loadWorkflowsFromCommit");
  try {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "shutdown-owner", email: "shutdown-owner@example.test", password: "shutdown-password" });
    const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name: user.username }, { name: "workflow" });
    const dir = repoDir(srv.dataDir, repo);
    const blob = await gitOk(["hash-object", "-w", "--stdin"], { cwd: dir, stdin: "on: push\njobs:\n  build:\n    runs-on: linux\n    steps: [{run: echo synthetic}]\n" });
    const workflowTree = await gitOk(["mktree"], { cwd: dir, stdin: `100644 blob ${blob}\tci.yml\n` });
    const githubTree = await gitOk(["mktree"], { cwd: dir, stdin: `040000 tree ${workflowTree}\tworkflows\n` });
    const tree = await gitOk(["mktree"], { cwd: dir, stdin: `040000 tree ${githubTree}\t.github\n` });
    const sha = await gitOk(["commit-tree", tree, "-m", "synthetic workflow"], { cwd: dir });
    await gitOk(["update-ref", "refs/heads/main", sha], { cwd: dir });
    load.mockImplementation(async (...args) => {
      if (args[0] === dir) { entered(); await gate; }
      return original(...args);
    });
    events.emit({ type: "push", action: "pushed", repo, sender: user, payload: { ref: "refs/heads/main", before: null, after: sha } });
    await reading;
    let stopped = false;
    stopping = srv.stop().then(() => { stopped = true; });
    await Bun.sleep(10);
    expect(stopped).toBe(false);
    release();
    await stopping;
    const saved = new Database(join(srv.dataDir, "buhtig.db"), { readonly: true });
    try {
      expect(saved.query("SELECT status, sha FROM workflow_runs WHERE repo_id=?").all(repo.id)).toEqual([{ status: "queued", sha }]);
      expect(saved.query("SELECT name FROM workflow_jobs").all()).toEqual([{ name: "build" }]);
    } finally { saved.close(); }
  } finally {
    release();
    if (stopping) await stopping; else await srv.stop();
    load.mockRestore();
    await rm(srv.tmp, { recursive: true, force: true });
  }
});
