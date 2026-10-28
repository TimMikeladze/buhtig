import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DockerBackend } from "../src/actions/backend.ts";
import { runJob } from "../src/actions/exec.ts";
import type { Contexts } from "../src/actions/expr.ts";
import { planWorkflow } from "../src/actions/plan.ts";
import { parseWorkflowFile } from "../src/actions/workflows.ts";

const IMAGE = "alpine:3.20";
const contexts = (): Contexts => ({ github: { event_name: "push", ref: "refs/heads/main", event: {} }, vars: {}, secrets: {}, needs: {}, inputs: {} });
const available = (await Bun.spawn(["docker", "info"], { stdout: "ignore", stderr: "ignore" }).exited) === 0;
const dockerTests = available ? describe : describe.skip;
let tmp: string;
beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "buhtig-runner-boundaries-")); });
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

async function docker(args: string[]) {
  const proc = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  return { code: await proc.exited, stdout: await proc.stdout.text(), stderr: await proc.stderr.text() };
}

async function planned(steps: string, extra = "") {
  const workflow = await parseWorkflowFile(".github/workflows/review.yml", `on: push\njobs:\n  job:\n    runs-on: ubuntu-latest\n${extra}    steps:\n${steps}`);
  expect(workflow.errors).toEqual([]);
  return planWorkflow(workflow.model!, contexts()).jobs[0]!;
}

function backend() { return new DockerBackend({ image: IMAGE, name: `buhtig-boundary-${crypto.randomUUID().slice(0, 8)}` }); }

test("trusted Docker image validation preserves registry ports, tags and digests", () => {
  const previousNetwork = Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK;
  Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK = "1";
  try {
  for (const image of [IMAGE, "localhost:5000/team/image:v1", `ghcr.io/team/image@sha256:${"a".repeat(64)}`]) {
    expect(() => new DockerBackend({ image, name: "image-validation" })).not.toThrow();
  }
  for (const image of ["", "-image", "image name", "image\nname"]) {
    expect(() => new DockerBackend({ image, name: "image-validation" })).toThrow(/image/i);
    expect(() => new DockerBackend({ image: IMAGE, name: "image-validation", services: [{ id: "service", image, env: {}, ports: [], options: [] }] })).toThrow(/image/i);
  }
  } finally { if (previousNetwork === undefined) delete Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK; else Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK = previousNetwork; }
});

dockerTests("runner boundaries", () => {
  test.each(["cancel", "timeout"])("%s removes Docker action siblings", async (reason) => {
    const name = `buhtig-interrupt-${crypto.randomUUID().slice(0, 8)}`;
    const execution = new DockerBackend({ image: IMAGE, name });
    const controller = new AbortController();
    const job = await planned(`      - uses: docker://${IMAGE}\n        with:\n          entrypoint: /bin/sh\n          args: '-c "echo action-started; sleep 30"'\n`);
    try {
      const result = await runJob(job, {
        workspace: join(tmp, reason), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution,
        signal: controller.signal, timeoutMinutes: reason === "timeout" ? 0.03 : 1,
        onLog(line) { if (reason === "cancel" && line === "action-started") controller.abort(); },
      });
      expect(result.conclusion).toBe(reason === "cancel" ? "cancelled" : "failure");
      expect((await docker(["ps", "-aq", "--filter", `label=buhtig.action-owner=${execution.actionOwner}`])).stdout.trim()).toBe("");
      expect((await docker(["network", "inspect", `${name}-net`])).code).not.toBe(0);
    } finally { await execution.stop(); }
  });

  test("a workflow rejects an option-shaped action image", async () => {
    const job = await planned(`      - uses: docker://--label=buhtig-test=invalid-image\n        with:\n          args: ${IMAGE} /bin/true\n`);
    const execution = backend();
    try {
      const result = await runJob(job, { workspace: join(tmp, "image"), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution });
      expect(result.conclusion).toBe("failure");
    } finally { await execution.stop(); }
  });

  test.each(["GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STATE", "GITHUB_STEP_SUMMARY"])("%s rejects a replacement symlink", async (channel) => {
    const outside = join(tmp, "synthetic-outside.env");
    await writeFile(outside, "SYNTHETIC_SECRET=outside-runtime-root\n");
    const job = await planned(`      - id: channel\n        shell: sh\n        run: |\n          rm "$${channel}"\n          ln -s ${outside} "$${channel}"\n`);
    const execution = backend();
    try {
      const result = await runJob(job, { workspace: join(tmp, channel), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution });
      expect(result.conclusion).toBe("failure");
      expect(result.steps[0]!.outputs).toEqual({});
    } finally { await execution.stop(); }
  });

  test("Docker receives explicit job environment without ambient runner credentials", async () => {
    const previous = Bun.env.BUHTIG_RUNNER_TOKEN;
    Bun.env.BUHTIG_RUNNER_TOKEN = "synthetic-runner-credential";
    const execution = backend();
    try {
      const job = await planned(`      - id: env\n        shell: sh\n        env:\n          STEP_VALUE: step\n        run: |\n          echo "ambient=\${BUHTIG_RUNNER_TOKEN-unset}" >> "$GITHUB_OUTPUT"\n          echo "explicit=$EXPLICIT_VALUE/$WORKFLOW_VALUE/$JOB_VALUE/$STEP_VALUE" >> "$GITHUB_OUTPUT"\n`, "    env:\n      JOB_VALUE: job\n");
      const result = await runJob(job, { workspace: join(tmp, "environment"), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution, env: { EXPLICIT_VALUE: "explicit" }, workflowEnv: { WORKFLOW_VALUE: "workflow" } });
      expect(result.conclusion).toBe("success");
      expect(result.steps[0]!.outputs).toEqual({ ambient: "unset", explicit: "explicit/workflow/job/step" });
    } finally {
      await execution.stop();
      if (previous === undefined) delete Bun.env.BUHTIG_RUNNER_TOKEN; else Bun.env.BUHTIG_RUNNER_TOKEN = previous;
    }
  });

  test("oversized runtime channels fail before their contents are parsed", async () => {
    const job = await planned(`      - shell: sh\n        run: head -c 1048577 /dev/zero > "$GITHUB_STEP_SUMMARY"\n`);
    const execution = backend();
    try {
      const result = await runJob(job, { workspace: join(tmp, "large-channel"), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution });
      expect(result.conclusion).toBe("failure");
    } finally { await execution.stop(); }
  });

  test("a runtime FIFO is rejected without waiting for a writer", async () => {
    const job = await planned(`      - shell: sh\n        run: rm "$GITHUB_OUTPUT" && mkfifo "$GITHUB_OUTPUT"\n`);
    const execution = backend();
    try {
      const result = await runJob(job, { workspace: join(tmp, "runtime-fifo"), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution });
      expect(result.conclusion).toBe("failure");
    } finally { await execution.stop(); }
  }, 5000);

  test("failed trusted preparation removes services started before the failure", async () => {
    const previousNetwork = Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK;
    Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK = "1";
    try {
    const name = `buhtig-partial-${crypto.randomUUID().slice(0, 8)}`;
    const execution = new DockerBackend({ image: IMAGE, name, services: [
      { id: "first", image: "redis:7-alpine", env: {}, ports: [], options: [] },
      { id: "second", image: IMAGE, env: {}, ports: [], options: ["--health-interval=invalid-duration"] },
    ] });
    const paths = { workspace: join(tmp, "partial"), tempDir: join(tmp, "partial-temp"), cacheDir: join(tmp, "cache") };
    await Promise.all(Object.values(paths).map((path) => mkdir(path, { recursive: true })));
    try {
      await expect(execution.prepare(paths)).rejects.toThrow(/service/i);
      expect((await docker(["inspect", `${name}-first`])).code).not.toBe(0);
      expect((await docker(["network", "inspect", `${name}-net`])).code).not.toBe(0);
    } finally { await execution.stop(); }
    } finally { if (previousNetwork === undefined) delete Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK; else Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK = previousNetwork; }
  });

  test("runJob removes its containers and network when a step fails", async () => {
    const name = `buhtig-exit-${crypto.randomUUID().slice(0, 8)}`;
    const execution = new DockerBackend({ image: IMAGE, name });
    try {
      const result = await runJob(await planned("      - run: exit 1\n        shell: sh\n"), { workspace: join(tmp, "failed-step"), cacheDir: join(tmp, "cache"), contexts: contexts(), backend: execution });
      expect(result.conclusion).toBe("failure");
      expect((await docker(["inspect", name])).code).not.toBe(0);
      expect((await docker(["network", "inspect", `${name}-net`])).code).not.toBe(0);
    } finally { await execution.stop(); }
  });
});

test("unsafe host execution retains its ambient environment", async () => {
  const previous = Bun.env.BUHTIG_RUNNER_BOUNDARY_MARKER;
  Bun.env.BUHTIG_RUNNER_BOUNDARY_MARKER = "synthetic-host-value";
  try {
    const job = await planned(`      - id: env\n        shell: sh\n        run: echo "ambient=$BUHTIG_RUNNER_BOUNDARY_MARKER" >> "$GITHUB_OUTPUT"\n`);
    const result = await runJob(job, { workspace: join(tmp, "unsafe-host"), cacheDir: join(tmp, "cache"), contexts: contexts() });
    expect(result.conclusion).toBe("success");
    expect(result.steps[0]!.outputs.ambient).toBe("synthetic-host-value");
  } finally {
    if (previous === undefined) delete Bun.env.BUHTIG_RUNNER_BOUNDARY_MARKER; else Bun.env.BUHTIG_RUNNER_BOUNDARY_MARKER = previous;
  }
});
