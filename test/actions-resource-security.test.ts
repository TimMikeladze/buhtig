import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Contexts } from "../src/actions/expr.ts";
import { expandMatrix, planWorkflow } from "../src/actions/plan.ts";
import { expandWorkflow } from "../src/actions/reusable.ts";
import { loadWorkflowsFromCommit, parseWorkflowFile } from "../src/actions/workflows.ts";
import * as gitExec from "../src/git/exec.ts";
import { repoDir, type Repo } from "../src/services/repos.ts";
import { ensureSearch, indexCode, indexRepoCode, queueCodeIndex } from "../src/services/search-index.ts";
import { startTestServer } from "./helpers.ts";

const roots: string[] = [];
const contexts = (): Contexts => ({ github: {}, vars: {}, secrets: {}, needs: {}, inputs: {} });
const values = Array.from({ length: 256 }, (_, i) => i);
const SIMPLE = "on: push\njobs:\n  build:\n    runs-on: linux\n    steps: [{run: echo safe}]\n";
const repo: Repo = { id: 1, owner: "fixture", owner_type: "user", owner_user_id: "fixture", owner_org_id: null, name: "resources", description: "", visibility: "private", default_branch: "main", archived: 0, forked_from_id: null, created_at: "" };

function paddedWorkflow(source: string, bytes: number): string {
  return source + "#" + "x".repeat(bytes - Buffer.byteLength(source) - 1);
}

async function temp() {
  const root = await mkdtemp(join(tmpdir(), "buhtig-resources-"));
  roots.push(root);
  return root;
}

interface Entry { path: string; text?: string; sha?: string; mode?: string }

async function commitTree(dir: string, entries: Entry[]) {
  await mkdir(dir, { recursive: true });
  await gitExec.gitOk(["init", "--bare", "--quiet", "--initial-branch=main"], { cwd: dir });
  const blobs = await Promise.all(entries.map(async (entry) => ({ ...entry, sha: entry.sha ?? await gitExec.gitOk(["hash-object", "-w", "--stdin"], { cwd: dir, stdin: entry.text ?? "" }) })));
  async function tree(items: typeof blobs): Promise<string> {
    const lines: string[] = [];
    const dirs = new Map<string, typeof blobs>();
    for (const item of items) {
      const slash = item.path.indexOf("/");
      if (slash < 0) lines.push(`${item.mode ?? "100644"} blob ${item.sha}\t${item.path}\0`);
      else {
        const name = item.path.slice(0, slash);
        const nested = dirs.get(name) ?? [];
        nested.push({ ...item, path: item.path.slice(slash + 1) });
        dirs.set(name, nested);
      }
    }
    for (const [name, nested] of dirs) lines.push(`040000 tree ${await tree(nested)}\t${name}\0`);
    return gitExec.gitOk(["mktree", "-z"], { cwd: dir, stdin: lines.join("") });
  }
  const sha = await gitExec.gitOk(["commit-tree", await tree(blobs), "-m", "resource fixture"], { cwd: dir });
  await gitExec.gitOk(["update-ref", "refs/heads/main", sha], { cwd: dir });
  return sha;
}

function database() {
  const db = new Database(":memory:");
  db.run("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  ensureSearch(db);
  return db;
}

function observeBlobReads() {
  const reads: { args: string[]; bytes: number }[] = [];
  const original = gitExec.git;
  const spy = spyOn(gitExec, "git").mockImplementation(async (args, opts) => {
    const result = await original(args, opts);
    if (args[0] === "show" || (args[0] === "cat-file" && args[1] === "blob")) reads.push({ args: [...args], bytes: Buffer.byteLength(result.stdout) });
    return result;
  });
  return { reads, restore: () => spy.mockRestore() };
}

afterAll(async () => { await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))); });

describe("bounded workflow planning", () => {
  test("rejects oversized products before exclude can reduce them", () => {
    expect(() => expandMatrix({ a: values.slice(0, 17), b: values.slice(0, 17), exclude: [{}] })).toThrow(/256/);
  });

  test("include cannot append a 257th leg, while matching includes remain usable at the limit", () => {
    expect(() => expandMatrix({ a: [0], include: values.map((a) => ({ a: a + 1 })) })).toThrow(/256/);
    const allowed = expandMatrix({ a: values, include: [{ a: 0, experimental: true }] });
    expect(allowed).toHaveLength(256);
    expect(allowed[0]).toEqual({ a: 0, experimental: true });
  });

  test("matrix limit failures become visible planning errors", async () => {
    const yaml = `on: push\njobs:\n  build:\n    runs-on: linux\n    strategy:\n      matrix:\n        a: [0,1,2,3,4,5,6,7,8,9]\n        b: [0,1,2,3,4,5,6,7,8,9]\n        c: [0,1,2,3,4,5,6,7,8,9]\n    steps: [{run: echo safe}]\n`;
    const workflow = await parseWorkflowFile("ci.yml", yaml);
    expect(workflow.errors).toEqual([]);
    const plan = planWorkflow(workflow.model!, contexts());
    expect(plan.jobs.length).toBe(0);
    expect(plan.errors.join(" ")).toMatch(/build.*256/);
  });

  test("separate jobs share a 1024-job workflow budget", async () => {
    const workflow = await parseWorkflowFile("ci.yml", `on: push\njobs:\n  build:\n    runs-on: linux\n    strategy:\n      matrix: {a: [${values.join(",")}]}\n    steps: [{run: echo safe}]\n`);
    expect(workflow.errors).toEqual([]);
    const jobs = Array.from({ length: 5 }, (_, i) => ({ ...workflow.model!.jobs[0]!, id: `build${i}` }));
    const plan = planWorkflow({ ...workflow.model!, jobs }, contexts());
    expect(plan.jobs.length).toBeLessThanOrEqual(1024);
    expect(plan.errors.join(" ")).toMatch(/1024/);
  });

  test("reusable workflows share the caller's budget and allow exactly 1024 leaf jobs", async () => {
    const called = `on: workflow_call\njobs:\n  leaf:\n    runs-on: linux\n    strategy:\n      matrix: {a: [${values.join(",")}]}\n    steps: [{run: echo safe}]\n`;
    for (const count of [4, 5]) {
      const content = `on: push\njobs:\n  call:\n    strategy:\n      matrix: {a: [${values.slice(0, count).join(",")}]}\n    uses: ./.github/workflows/called.yml\n`;
      const parsed = await parseWorkflowFile("ci.yml", content);
      expect(parsed.errors).toEqual([]);
      const result = await expandWorkflow({ content, path: "ci.yml", model: parsed.model!, contexts: contexts() }, async () => ({ path: "called.yml", content: called }));
      if (count === 4) {
        expect(result.errors).toEqual([]);
        expect(result.jobs).toHaveLength(1024);
      } else {
        expect(result.jobs.length).toBeLessThanOrEqual(1024);
        expect(result.errors.join(" ")).toMatch(/1024/);
      }
    }
  });

  test("resolved reusable metadata charges repeated calls and root bytes against one 8MiB budget", async () => {
    const called = paddedWorkflow(SIMPLE.replace("on: push", "on: workflow_call"), 1024 * 1024);
    for (const count of [7, 8]) {
      const content = paddedWorkflow(`on: push\njobs:\n  call:\n    strategy:\n      matrix: {a: [${values.slice(0, count).join(",")}]}\n    uses: ./.github/workflows/called.yml\n`, 1024 * 1024);
      const parsed = await parseWorkflowFile("ci.yml", content);
      expect(parsed.errors.length).toBe(0);
      const result = await expandWorkflow({ content, path: "ci.yml", model: parsed.model!, contexts: contexts() }, async () => ({ path: "called.yml", content: called }));
      if (count === 7) {
        expect(result.errors.length).toBe(0);
        expect(result.jobs.length).toBe(7);
      } else {
        expect(result.jobs.length).toBe(0);
        expect(result.errors.join(" ")).toMatch(/resolved workflow metadata.*8388608/i);
      }
    }
  });

  test("resolved reusable metadata counts UTF-8 bytes and stops resolving on overflow", async () => {
    const content = `on: push\njobs:\n  call:\n    strategy:\n      matrix: {a: [${values.slice(0, 16).join(",")}]}\n    uses: ./.github/workflows/called.yml\n`;
    const called = SIMPLE.replace("on: push", "on: workflow_call") + "#" + "é".repeat(300 * 1024);
    const parsed = await parseWorkflowFile("ci.yml", content);
    expect(parsed.errors.length).toBe(0);
    let resolved = 0;
    const result = await expandWorkflow({ content, path: "ci.yml", model: parsed.model!, contexts: contexts() }, async () => { resolved++; return { path: "called.yml", content: called }; });
    expect(result.jobs.length).toBe(0);
    expect(result.errors.join(" ")).toMatch(/resolved workflow metadata.*8388608/i);
    expect(resolved).toBeLessThan(16);
  });

  test("expanded reusable content charges every leaf and the root once against 8MiB", async () => {
    const content = paddedWorkflow("on: push\njobs:\n  call:\n    uses: ./.github/workflows/called.yml\n", 1024 * 1024);
    const parsed = await parseWorkflowFile("ci.yml", content);
    expect(parsed.errors.length).toBe(0);
    for (const count of [14, 15, 20]) {
      const called = paddedWorkflow(`on: workflow_call\njobs:\n  leaf:\n    runs-on: linux\n    strategy:\n      matrix: {a: [${values.slice(0, count).join(",")}]}\n    steps: [{run: echo safe}]\n`, 500 * 1024);
      const result = await expandWorkflow({ content, path: "ci.yml", model: parsed.model!, contexts: contexts() }, async () => ({ path: "called.yml", content: called }));
      if (count === 14) {
        expect(result.errors.length).toBe(0);
        expect(result.jobs.length).toBe(14);
      } else {
        expect(result.jobs.length).toBe(0);
        expect(result.errors.join(" ")).toMatch(/expanded workflow content.*8388608/i);
      }
    }
    const ordinary = paddedWorkflow(`on: push\njobs:\n  build:\n    runs-on: linux\n    strategy:\n      matrix: {a: [${values.join(",")}]}\n    steps: [{run: echo safe}]\n`, 1024 * 1024);
    const ordinaryParsed = await parseWorkflowFile("ci.yml", ordinary);
    const result = await expandWorkflow({ content: ordinary, path: "ci.yml", model: ordinaryParsed.model!, contexts: contexts() }, async () => { throw new Error("ordinary jobs cannot resolve a workflow"); });
    expect(result.errors.length).toBe(0);
    expect(result.jobs.length).toBe(256);
    expect(result.jobs.every((job) => job.workflowContent === undefined)).toBe(true);
  });
});

test("commit workflow discovery rejects oversized files and symlinks before reading content", async () => {
  const dir = await temp();
  const sha = await commitTree(dir, [
    { path: ".github/workflows/good.yml", text: SIMPLE },
    { path: ".github/workflows/large.yml", text: SIMPLE + `#${"x".repeat(1024 * 1024)}\n` },
    { path: ".github/workflows/link.yml", text: SIMPLE, mode: "120000" },
  ]);
  const observed = observeBlobReads();
  try {
    const workflows = await loadWorkflowsFromCommit(dir, sha);
    expect(workflows.find((workflow) => workflow.path.endsWith("good.yml"))?.model?.jobs).toHaveLength(1);
    for (const name of ["large.yml", "link.yml"]) {
      const workflow = workflows.find((workflow) => workflow.path.endsWith(name));
      expect(workflow?.content.length).toBe(0);
      expect(workflow?.errors.length).toBeGreaterThan(0);
    }
    expect(observed.reads).toHaveLength(1);
  } finally { observed.restore(); }
});

test.each([
  { label: "file count", count: 129, bytes: SIMPLE.length, maxReads: 128 },
  { label: "aggregate bytes", count: 9, bytes: 1024 * 1024, maxReads: 8 },
])("commit workflow discovery bounds $label and reports overflow", async ({ count, bytes, maxReads }) => {
  const dir = await temp();
  await gitExec.gitOk(["init", "--bare", "--quiet"], { cwd: dir });
  const text = bytes === SIMPLE.length ? SIMPLE : SIMPLE + "#" + "x".repeat(bytes - SIMPLE.length - 1);
  const blob = await gitExec.gitOk(["hash-object", "-w", "--stdin"], { cwd: dir, stdin: text });
  const sha = await commitTree(dir, Array.from({ length: count }, (_, i) => ({ path: `.github/workflows/${String(i).padStart(3, "0")}.yml`, sha: blob })));
  const observed = observeBlobReads();
  try {
    const workflows = await loadWorkflowsFromCommit(dir, sha);
    expect(observed.reads.length).toBeLessThanOrEqual(maxReads);
    expect(observed.reads.reduce((sum, read) => sum + read.bytes, 0)).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(workflows.flatMap((workflow) => workflow.errors).map((error) => error.message).join(" ")).toMatch(/workflow discovery.*(128|8388608)/i);
    expect(workflows.filter((workflow) => workflow.model).length).toBe(maxReads);
  } finally { observed.restore(); }
});

test("repository indexing rejects ineligible tree entries before blob reads and removes stale rows", async () => {
  const dataDir = await temp();
  const dir = repoDir(dataDir, repo);
  await commitTree(dir, [
    { path: "good.ts", text: "const searchable = true;" },
    { path: "large.ts", text: "a".repeat(512 * 1024 + 1) },
    { path: "link.ts", text: "const symlinksecret = true;", mode: "120000" },
    { path: "vendor/lib.ts", text: "const vendoredsecret = true;" },
    { path: "image.png", text: "excludedextension" },
    { path: "binary.ts", text: "\0binary" },
  ]);
  const db = database();
  indexCode(db, repo.id, [{ path: "deleted.ts", text: "stalecontent" }]);
  const observed = observeBlobReads();
  try {
    expect(await indexRepoCode(db, dataDir, repo)).toBe(1);
    expect(db.query("SELECT path FROM search_code WHERE repo_id = ? ORDER BY path").all(repo.id)).toEqual([{ path: "good.ts" }]);
    expect(observed.reads).toHaveLength(2);
    expect(observed.reads.reduce((sum, read) => sum + read.bytes, 0)).toBeLessThan(100);
  } finally { observed.restore(); db.close(); }
});

test("the indexing byte budget counts binary input even when none of it is retained", async () => {
  const dataDir = await temp();
  const dir = repoDir(dataDir, repo);
  await mkdir(dir, { recursive: true });
  await gitExec.gitOk(["init", "--bare", "--quiet"], { cwd: dir });
  const sha = await gitExec.gitOk(["hash-object", "-w", "--stdin"], { cwd: dir, stdin: `\0${"a".repeat(512 * 1024 - 1)}` });
  await commitTree(dir, Array.from({ length: 65 }, (_, i) => ({ path: `binary${String(i).padStart(2, "0")}.ts`, sha })));
  const db = database();
  indexCode(db, repo.id, [{ path: "deleted.ts", text: "stalecontent" }]);
  const observed = observeBlobReads();
  try {
    await indexRepoCode(db, dataDir, repo);
    expect(observed.reads.reduce((sum, read) => sum + read.bytes, 0)).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(db.query("SELECT path FROM search_code WHERE repo_id = ?").all(repo.id)).toEqual([]);
  } finally { observed.restore(); db.close(); }
});

test.each(["workflows", "code"])("%s tree streaming skips oversized names and continues with normal files", async (kind) => {
  const dataDir = await temp();
  const dir = repoDir(dataDir, repo);
  const sha = await commitTree(dir, [
    { path: `.github/workflows/${"a".repeat(70000)}.yml`, text: SIMPLE },
    { path: ".github/workflows/zgood.yml", text: SIMPLE },
  ]);
  const db = database();
  const observed = observeBlobReads();
  try {
    if (kind === "workflows") {
      const workflows = await loadWorkflowsFromCommit(dir, sha);
      expect(workflows.length).toBe(1);
      expect(workflows[0]?.path).toBe(".github/workflows/zgood.yml");
      expect(workflows[0]?.errors).toEqual([]);
    } else {
      await indexRepoCode(db, dataDir, repo);
      expect(db.query("SELECT path FROM search_code WHERE repo_id = ?").all(repo.id)).toEqual([{ path: ".github/workflows/zgood.yml" }]);
    }
    expect(observed.reads.length).toBe(1);
  } finally { observed.restore(); db.close(); }
});

test("overlapping index passes leave only the latest complete repository tree", async () => {
  const dataDir = await temp();
  const dir = repoDir(dataDir, repo);
  await commitTree(dir, [{ path: "first.ts", text: "const firstversion = true;" }]);
  const db = database();
  let release!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  let firstRead = true;
  const original = gitExec.git;
  const spy = spyOn(gitExec, "git").mockImplementation(async (args, opts) => {
    const result = await original(args, opts);
    if (firstRead && args[0] === "cat-file" && args[1] === "blob") {
      firstRead = false;
      entered();
      await paused;
    }
    return result;
  });
  const passes: Promise<number>[] = [];
  try {
    passes.push(indexRepoCode(db, dataDir, repo));
    await ready;
    await commitTree(dir, [{ path: "second.ts", text: "const secondversion = true;" }]);
    passes.push(indexRepoCode(db, dataDir, repo));
    release();
    await Promise.all(passes);
    expect(db.query("SELECT path FROM search_code WHERE repo_id = ? ORDER BY path").all(repo.id)).toEqual([{ path: "second.ts" }]);
  } finally {
    release();
    await Promise.allSettled(passes);
    spy.mockRestore();
    db.close();
  }
});

test("server shutdown drains an active index pass and cancels its pending debounce", async () => {
  const srv = await startTestServer();
  await commitTree(repoDir(srv.dataDir, repo), [{ path: "good.ts", text: "const shutdownversion = true;" }]);
  let release!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  const original = gitExec.git;
  const spy = spyOn(gitExec, "git").mockImplementation(async (args, opts) => {
    const result = await original(args, opts);
    if (args[0] === "cat-file" && args[1] === "blob") { entered(); await paused; }
    return result;
  });
  const errors: unknown[][] = [];
  const log = spyOn(console, "error").mockImplementation((...args) => { errors.push(args); });
  const active = indexRepoCode(srv.ctx.db, srv.dataDir, repo);
  let stopped = false;
  let stopping: Promise<void> | undefined;
  try {
    await ready;
    queueCodeIndex(srv.ctx.db, srv.dataDir, repo);
    stopping = srv.stop().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const waitedForIndex = !stopped;
    release();
    const results = await Promise.allSettled([active, stopping]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(waitedForIndex).toBe(true);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(errors).toEqual([]);
  } finally {
    release();
    await Promise.allSettled([active, stopping]);
    if (!stopping) await srv.stop();
    spy.mockRestore();
    log.mockRestore();
    await rm(srv.tmp, { recursive: true, force: true });
  }
});
