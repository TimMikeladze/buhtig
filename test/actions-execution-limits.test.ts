import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotConfinedTree } from "../src/actions/files.ts";
import { fetchRepoAtRef } from "../src/actions/actions.ts";
import { HostBackend } from "../src/actions/backend.ts";
import { runJob } from "../src/actions/exec.ts";
import { planWorkflow } from "../src/actions/plan.ts";
import { parseWorkflowFile } from "../src/actions/workflows.ts";

let tmp: string;
const contexts = { github: {}, secrets: {}, vars: {}, inputs: {}, needs: {} };
beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "buhtig-execution-limits-")); });
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });
async function job(steps: string, extra = "") {
  const workflow = await parseWorkflowFile("ci.yml", `on: push\njobs:\n  run:\n    runs-on: linux\n${extra}    steps:\n${steps}`);
  expect(workflow.errors).toEqual([]);
  return planWorkflow(workflow.model!, contexts).jobs[0]!;
}
function options(name: string) { return { workspace: join(tmp, name), cacheDir: join(tmp, "cache"), contexts }; }

test("newline-free output fails before an oversized or partial secret reaches onLog", async () => {
  const lines: string[] = [];
  const planned = await job(`      - shell: python\n        run: print('x' * 8190 + 'secret-across-boundary' + 'x' * 2097152)\n`);
  const result = await runJob(planned, { ...options("huge-line"), contexts: { ...contexts, secrets: { TOKEN: "secret-across-boundary" } }, onLog: line => lines.push(line) });
  expect(result.conclusion).toBe("failure");
  expect(lines.every(line => Buffer.byteLength(line) <= 8192)).toBe(true);
  expect(lines.join("\n")).not.toContain("secret-across");
});

test("oversized add-mask commands fail closed before later output is accepted", async () => {
  const lines: string[] = [];
  const planned = await job(`      - shell: python\n        run: |\n          print('::add-mask::' + 'synthetic-secret-' * 1000)\n          print('synthetic-secret-' * 1000)\n      - if: always()\n        run: echo should-not-run\n`);
  const result = await runJob(planned, { ...options("huge-mask"), onLog: line => lines.push(line) });
  expect(result.conclusion).toBe("failure");
  expect(lines.join("\n")).not.toContain("synthetic-secret-");
  expect(lines.join("\n")).not.toContain("should-not-run");
});

test("bounded UTF-8 lines retain complete secret masks and add-mask semantics", async () => {
  const lines: string[] = [];
  const planned = await job(`      - shell: python\n        run: |\n          print('::add-mask::synthetic-dynamic-secret')\n          print('é' * 4000 + 'synthetic-dynamic-secret')\n`);
  const result = await runJob(planned, { ...options("utf8"), onLog: line => lines.push(line) });
  expect(result.conclusion).toBe("success");
  expect(lines).toEqual(["é".repeat(4000) + "***"]);
});

test("rapid workflow commands have a per-job bound", async () => {
  const planned = await job(`      - shell: python\n        run: |\n          for i in range(20000): print('::add-mask::synthetic-mask-' + str(i))\n`);
  expect((await runJob(planned, options("commands"))).conclusion).toBe("failure");
});

test("rapid ordinary output has a total per-job byte bound", async () => {
  let bytes = 0;
  const planned = await job(`      - shell: python\n        run: |\n          for i in range(1000): print('x' * 8000)\n`);
  const result = await runJob(planned, { ...options("total-output"), onLog: line => { bytes += Buffer.byteLength(line); } });
  expect(result.conclusion).toBe("failure");
  expect(bytes).toBeLessThan(5 * 1024 * 1024);
});

test("the declared job timeout stops steps that have a longer step timeout", async () => {
  const planned = await job(`      - shell: sh\n        timeout-minutes: 1\n        run: sleep 0.3; echo reached-end > marker\n`, "    timeout-minutes: 0.001\n");
  const opts = options("declared-timeout");
  expect((await runJob(planned, opts)).conclusion).toBe("failure");
  expect(await Bun.file(join(opts.workspace, "marker")).exists()).toBe(false);
});

test("the job timeout includes backend preparation", async () => {
  class SlowBackend extends HostBackend {
    async prepare(_paths: unknown, signal?: AbortSignal) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 400);
        signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      });
    }
  }
  const started = performance.now();
  const result = await runJob(await job("      - run: echo reached-step\n"), { ...options("prepare-timeout"), backend: new SlowBackend(), timeoutMinutes: 0.001 });
  expect(result.conclusion).toBe("failure");
  expect(result.steps).toEqual([]);
  expect(performance.now() - started).toBeLessThan(350);
});

test("cancellation stops action git resolution before its upstream responds", async () => {
  let reached: () => void;
  const request = new Promise<void>(resolve => { reached = resolve; });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() { reached(); await Bun.sleep(500); return new Response("missing", { status: 404 }); } });
  const controller = new AbortController();
  try {
    const started = performance.now();
    const pending = runJob(await job("      - uses: synthetic/action@main\n"), { ...options("fetch-cancel"), registry: `http://127.0.0.1:${server.port}`, signal: controller.signal });
    await request;
    controller.abort();
    expect((await pending).conclusion).toBe("cancelled");
    expect(performance.now() - started).toBeLessThan(400);
  } finally { await server.stop(true); }
});

test("the deadline includes post scripts and stops their children", async () => {
  const opts = options("post-timeout");
  await mkdir(join(opts.workspace, "action"), { recursive: true });
  await writeFile(join(opts.workspace, "action/action.yml"), "runs:\n  using: node20\n  main: main.js\n  post: post.js\n");
  await writeFile(join(opts.workspace, "action/main.js"), "console.log('main completed');\n");
  await writeFile(join(opts.workspace, "action/post.js"), "setTimeout(() => require('node:fs').writeFileSync('post-marker', 'late'), 500);\n");
  const result = await runJob(await job("      - uses: ./action\n"), { ...opts, timeoutMinutes: 0.003 });
  expect(result.conclusion).toBe("failure");
  expect(await Bun.file(join(opts.workspace, "post-marker")).exists()).toBe(false);
});

test.each([0, -1, NaN, Infinity])("invalid job timeout %s is rejected", async timeoutMinutes => {
  await expect(runJob(await job("      - run: echo invalid\n"), { ...options("invalid"), timeoutMinutes })).rejects.toThrow(/positive|finite/i);
});

test("invalid step timeout cannot leave a spawned child running", async () => {
  const opts = options("invalid-step");
  class ChildBackend extends HostBackend {
    override spawn(_command: string[], processOptions: { cwd: string; env: Record<string, string> }) {
      return super.spawn(["sh", "-c", "sleep 0.05; echo orphan > marker"], processOptions);
    }
  }
  const result = await runJob(await job("      - shell: sh\n        timeout-minutes: 0\n        run: echo invalid\n"), { ...opts, backend: new ChildBackend() });
  await Bun.sleep(100);
  expect(result.conclusion).toBe("failure");
  expect(await Bun.file(join(opts.workspace, "marker")).exists()).toBe(false);
});

test("escaped multiline add-mask commands mask each emitted line", async () => {
  const lines: string[] = [];
  const planned = await job("      - shell: sh\n        run: |\n          echo '::add-mask::synthetic-first%0Asynthetic-second'\n          echo synthetic-first\n          echo synthetic-second\n");
  expect((await runJob(planned, { ...options("multiline-mask"), onLog: line => lines.push(line) })).conclusion).toBe("success");
  expect(lines).toEqual(["***", "***"]);
});


test("failed action fetches cannot publish an incomplete cache entry", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("missing", { status: 404 }) });
  const opts = { ...options("incomplete-cache"), cacheDir: join(tmp, "incomplete-cache"), registry: `http://127.0.0.1:${server.port}` };
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(fetchRepoAtRef("synthetic", "missing", "a".repeat(40), opts)).rejects.toThrow(/fetching/i);
    }
  } finally { await server.stop(true); }
});


test("cancelled build snapshots do not copy another context file", async () => {
  const root = join(tmp, "cancelled-context");
  const destination = join(tmp, "cancelled-snapshot");
  await mkdir(root);
  await mkdir(destination);
  await writeFile(join(root, "input.txt"), "synthetic context");
  const controller = new AbortController();
  controller.abort();
  await expect(snapshotConfinedTree(root, "", destination, undefined, controller.signal)).rejects.toThrow();
  expect(await Bun.file(join(destination, "input.txt")).exists()).toBe(false);
});

test("rejected job setup does not leave a deadline timer running", async () => {
  const module = new URL("../src/actions/exec.ts", import.meta.url).pathname;
  const parser = new URL("../src/actions/workflows.ts", import.meta.url).pathname;
  const planner = new URL("../src/actions/plan.ts", import.meta.url).pathname;
  const script = `const { runJob } = await import(${JSON.stringify(module)}); const { parseWorkflowFile } = await import(${JSON.stringify(parser)}); const { planWorkflow } = await import(${JSON.stringify(planner)}); const contexts = { github: {}, secrets: Object.fromEntries(Array.from({length:4097}, (_,i) => ["TOKEN"+i, "synthetic-secret-"+i])), vars: {}, inputs: {}, needs: {} }; const workflow = await parseWorkflowFile("ci.yml", "on: push\\njobs:\\n  run:\\n    runs-on: linux\\n    steps: [{run: echo invalid}]\\n"); try { await runJob(planWorkflow(workflow.model, contexts).jobs[0], { workspace: ${JSON.stringify(join(tmp, "setup-workspace"))}, cacheDir: ${JSON.stringify(join(tmp, "cache"))}, contexts }); process.exitCode = 1; } catch {}`;
  const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "ignore", stderr: "pipe", timeout: 1000, killSignal: "SIGKILL" });
  expect(await proc.exited).toBe(0);
});
