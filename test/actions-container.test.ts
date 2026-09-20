import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DockerBackend, containerSpec, serviceSpecs } from "../src/actions/backend.ts";
import { runJob } from "../src/actions/exec.ts";
import type { Contexts } from "../src/actions/expr.ts";
import { planWorkflow } from "../src/actions/plan.ts";
import { parseWorkflowFile } from "../src/actions/workflows.ts";
import { runRunner } from "../src/runner-cli.ts";
import { makeTempDir } from "./helpers.ts";

const IMAGE = "alpine:3.20";

async function dockerUp(): Promise<boolean> {
  const proc = Bun.spawn(["docker", "info"], { stdout: "ignore", stderr: "ignore" });
  return (await proc.exited) === 0;
}

const available = await dockerUp();
const describeDocker = available ? describe : describe.skip;

let tmp: string;
const contexts = (): Contexts => ({ github: { event_name: "push", ref: "refs/heads/main", event: {} }, vars: {}, secrets: {}, needs: {}, inputs: {} });

async function planOne(yaml: string, jobKey = "job") {
  const workflow = await parseWorkflowFile(".github/workflows/c.yml", yaml);
  expect(workflow.errors).toEqual([]);
  const plan = planWorkflow(workflow.model!, contexts());
  return plan.jobs.find((job) => job.key === jobKey)!;
}

beforeAll(async () => {
  tmp = await makeTempDir("buhtig-container-");
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("reading container: and services: off a job", () => {
  test("a plain image, a mapping, and services with env and ports", async () => {
    const job = await planOne(`name: C
on: push
jobs:
  job:
    runs-on: ubuntu-latest
    container:
      image: node:20
      options: --cpus 1
      env:
        MODE: test
    services:
      redis:
        image: redis:7-alpine
        ports: ["6379/tcp"]
        env:
          X: "1"
    steps:
      - run: echo hi
`);
    expect(containerSpec(job, contexts())).toEqual({ image: "node:20", env: { MODE: "test" }, options: ["--cpus", "1"] });
    expect(serviceSpecs(job, contexts())).toEqual([{ id: "redis", image: "redis:7-alpine", env: { X: "1" }, ports: ["6379/tcp"], options: [] }]);

    const plain = await planOne("on: push\njobs:\n  job:\n    runs-on: ubuntu-latest\n    container: node:20\n    steps: [{run: echo hi}]\n");
    expect(containerSpec(plain, contexts())?.image).toBe("node:20");
  });
});

describeDocker("the container backend", () => {
  test("runs a job inside a container: mounted workspace, mapped runtime files, read-only root", async () => {
    const workspace = join(tmp, "ws");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "marker.txt"), "in-the-container\n");

    const job = await planOne(`on: push
jobs:
  job:
    runs-on: ubuntu-latest
    defaults:
      run:
        shell: sh
    steps:
      - id: one
        run: |
          cat marker.txt
          echo "temp=$RUNNER_TEMP"
          echo "where=$(pwd)"
          echo "value=42" >> "$GITHUB_OUTPUT"
      - id: two
        run: touch /should-not-be-writable || echo "root is read-only"
`);
    const lines: string[] = [];
    const backend = new DockerBackend({ image: IMAGE, name: `buhtig-test-${crypto.randomUUID().slice(0, 8)}` });
    try {
      const result = await runJob(job, {
        workspace,
        contexts: contexts(),
        cacheDir: join(tmp, "cache"),
        backend,
        onLog: (line) => lines.push(line),
      });
      const log = lines.join("\n");
      expect(result.conclusion).toBe("success");
      // The workspace is the one on this machine, seen from the container's own paths.
      expect(log).toContain("in-the-container");
      expect(log).toContain("temp=/github/temp");
      expect(log).toContain("where=/github/workspace");
      expect(log).toContain("root is read-only");
      // A runtime file written inside the container is read back out here.
      expect(result.steps[0]!.outputs.value).toBe("42");
    } finally {
      await backend.stop();
    }
  }, 180_000);

  test("a service container is reachable from the job by its id", async () => {
    const workspace = join(tmp, "ws-services");
    await mkdir(workspace, { recursive: true });
    const job = await planOne(`on: push
jobs:
  job:
    runs-on: ubuntu-latest
    services:
      cache:
        image: redis:7-alpine
    steps:
      - run: nc -z cache 6379 && echo "reached the service"
        shell: sh
`);
    const lines: string[] = [];
    const backend = new DockerBackend({
      image: IMAGE,
      name: `buhtig-test-${crypto.randomUUID().slice(0, 8)}`,
      services: serviceSpecs(job, contexts()),
    });
    try {
      const result = await runJob(job, { workspace, contexts: contexts(), cacheDir: join(tmp, "cache"), backend, onLog: (line) => lines.push(line) });
      expect(lines.join("\n")).toContain("reached the service");
      expect(result.conclusion).toBe("success");
      expect(backend.services()).toMatchObject({ cache: { network: expect.any(String) } });
    } finally {
      await backend.stop();
    }
  }, 240_000);

  test("a docker action runs as a sibling container", async () => {
    const workspace = join(tmp, "ws-action");
    await mkdir(workspace, { recursive: true });
    const job = await planOne(`on: push
jobs:
  job:
    runs-on: ubuntu-latest
    steps:
      - uses: docker://alpine:3.20
        with:
          entrypoint: /bin/echo
          args: hello from a docker action
`);
    const lines: string[] = [];
    const backend = new DockerBackend({ image: IMAGE, name: `buhtig-test-${crypto.randomUUID().slice(0, 8)}` });
    try {
      const result = await runJob(job, { workspace, contexts: contexts(), cacheDir: join(tmp, "cache"), backend, onLog: (line) => lines.push(line) });
      expect(result.conclusion).toBe("success");
      expect(lines.join("\n")).toContain("hello from a docker action");
    } finally {
      await backend.stop();
    }
  }, 180_000);
});

describe("the runner's own boundary", () => {
  test("--backend host is refused without --unsafe-host, and says why", async () => {
    const promise = runRunner(["--url", "http://127.0.0.1:1", "--token", "bhr_x", "--backend", "host"]);
    await expect(promise).rejects.toThrow(/no boundary/);
  });

  test("a docker action is an error on the host backend", async () => {
    const workspace = join(tmp, "ws-host");
    await mkdir(workspace, { recursive: true });
    const job = await planOne("on: push\njobs:\n  job:\n    runs-on: ubuntu-latest\n    steps: [{uses: 'docker://alpine:3.20'}]\n");
    const lines: string[] = [];
    const result = await runJob(job, { workspace, contexts: contexts(), cacheDir: join(tmp, "cache"), onLog: (line) => lines.push(line) });
    expect(result.conclusion).toBe("failure");
    expect(lines.join("\n")).toContain("need the container backend");
  }, 30_000);
});
