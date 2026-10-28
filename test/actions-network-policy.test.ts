import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isIP } from "node:net";
import { DockerBackend, buildActionImage, spawnDockerAction } from "../src/actions/backend.ts";
import { collectProcess, killProcess } from "../src/actions/execution.ts";

const available = await collectProcess(["docker", "image", "inspect", "alpine:3.20"], { signal: AbortSignal.timeout(3000) }).then(result => result.code === 0, () => false);
const dockerTests = available ? describe : describe.skip;
let tmp: string;
beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "buhtig-network-policy-")); });
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });
async function env<T>(key: string, value: string | undefined, action: () => Promise<T>): Promise<T> {
  const previous = Bun.env[key];
  if (value === undefined) delete Bun.env[key]; else Bun.env[key] = value;
  try { return await action(); }
  finally { if (previous === undefined) delete Bun.env[key]; else Bun.env[key] = previous; }
}
async function paths(name: string) {
  const result = { workspace: join(tmp, name, "workspace"), tempDir: join(tmp, name, "temp"), cacheDir: join(tmp, name, "cache") };
  await Promise.all(Object.values(result).map(path => mkdir(path, { recursive: true })));
  return result;
}

async function capture(proc: Bun.Subprocess<"ignore", "pipe", "pipe">, signal: AbortSignal) {
  const abort = () => killProcess(proc);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
    signal.throwIfAborted();
    return { stdout, stderr, code };
  } finally {
    signal.removeEventListener("abort", abort);
    killProcess(proc);
    await proc.exited;
  }
}

test("default Docker policy rejects registry hosts that can target runner services", async () => {
  await env("BUHTIG_RUNNER_UNSAFE_NETWORK", undefined, async () => {
    for (const image of ["localhost:5000/image:v1", "127.0.0.1:5000/image:v1", "192.168.1.2/image", "private.internal/image", "[::1]:5000/image"]) {
      expect(() => new DockerBackend({ image, name: "blocked-registry" })).toThrow(/registry/i);
    }
  });
});

test("services require the explicit trusted network opt-in", async () => {
  await env("BUHTIG_RUNNER_UNSAFE_NETWORK", undefined, async () => {
    expect(() => new DockerBackend({ image: "alpine:3.20", name: "blocked-services", services: [{ id: "db", image: "alpine:3.20", env: {}, ports: ["6379:6379"], options: [] }] })).toThrow(/BUHTIG_RUNNER_UNSAFE_NETWORK/);
  });
});

test("Dockerfile builds require a separate explicit operator opt-in", async () => {
  await env("BUHTIG_RUNNER_ALLOW_BUILDS", undefined, async () => {
    const root = join(tmp, "blocked-build");
    await mkdir(root);
    await writeFile(join(root, "Dockerfile"), "FROM scratch\n");
    const tag = `buhtig-blocked-build:${crypto.randomUUID()}`;
    try {
      await expect(buildActionImage({ fileRoot: root, relativeDir: "" }, "Dockerfile", tag)).rejects.toThrow(/BUHTIG_RUNNER_ALLOW_BUILDS/);
    } finally { await collectProcess(["docker", "image", "rm", tag], { signal: AbortSignal.timeout(1000) }); }
  });
});

dockerTests("default Docker network boundary", () => {
  test("the job and sibling action cannot reach a host service", async () => {
    await env("BUHTIG_RUNNER_UNSAFE_NETWORK", undefined, async () => {
      const server = Bun.serve({ hostname: "0.0.0.0", port: 0, fetch: () => new Response("host-service-sentinel") });
      const suffix = crypto.randomUUID().slice(0, 8);
      const control = `buhtig-network-control-${suffix}`;
      const backend = new DockerBackend({ image: "alpine:3.20", name: `buhtig-no-network-${suffix}` });
      const locations = await paths("isolated");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException("Network probe exceeded its deadline", "TimeoutError")), 4000);
      const checks: Promise<{ stdout: string; stderr: string; code: number }>[] = [];
      const docker = (args: string[]) => collectProcess(["docker", ...args], { signal: controller.signal });
      try {
        const started = await docker(["run", "-d", "--rm", "--pull=never", "--network", "bridge", "--add-host", "host.docker.internal:host-gateway", "--name", control, "--entrypoint", "/bin/sh", "alpine:3.20", "-c", "exec tail -f /dev/null"]);
        expect(started.code).toBe(0);
        const hosts = await docker(["exec", control, "cat", "/etc/hosts"]);
        expect(hosts.code).toBe(0);
        const hostAddress = hosts.stdout.split("\n").map(line => line.trim().split(/\s+/)).find(fields => fields.slice(1).includes("host.docker.internal") && isIP(fields[0] ?? ""))?.[0];
        expect(hostAddress).toBeDefined();
        const url = `http://${isIP(hostAddress!) === 6 ? `[${hostAddress}]` : hostAddress}:${server.port}`;
        const command = ["wget", "-qO-", "-T", "1", url];
        const reachable = await docker(["exec", control, ...command]);
        expect(reachable.code).toBe(0);
        expect(reachable.stdout).toBe("host-service-sentinel");

        await backend.prepare(locations, controller.signal);
        checks.push(capture(backend.spawn(command, { cwd: locations.workspace, env: { PATH: "/usr/bin:/bin" } }), controller.signal));
        checks.push(spawnDockerAction(backend, { image: "alpine:3.20", entrypoint: command[0], args: command.slice(1), env: {}, workspace: locations.workspace, tempDir: locations.tempDir, signal: controller.signal }).then(proc => capture(proc, controller.signal)));
        for (const result of await Promise.all(checks)) {
          expect(result.stdout).not.toContain("host-service-sentinel");
          expect(result.code).not.toBe(0);
        }
      } finally {
        clearTimeout(timer);
        controller.abort();
        await Promise.allSettled(checks);
        try {
          await Promise.all([
            backend.stop(),
            collectProcess(["docker", "rm", "-f", control], { signal: AbortSignal.timeout(2000) }),
          ]);
        } finally { await server.stop(true); }
      }
    });
  }, 15000);

  test("trusted network opt-in permits service configuration", async () => {
    await env("BUHTIG_RUNNER_UNSAFE_NETWORK", "1", async () => {
      const backend = new DockerBackend({ image: "alpine:3.20", name: `buhtig-trusted-network-${crypto.randomUUID().slice(0, 8)}`, services: [{ id: "service", image: "alpine:3.20", env: {}, ports: [], options: [] }] });
      expect(backend.network).not.toBe("none");
    });
  });
});

test("default preparation refuses uncached images before requesting a daemon pull", async () => {
  const root = join(tmp, "pull-policy");
  await mkdir(root);
  const marker = join(root, "pull-requested");
  await writeFile(join(root, "docker"), `#!/bin/sh\nif [ "$1" = run ]; then\n  for arg in "$@"; do [ "$arg" = --pull=never ] && exit 17; done\n  touch '${marker}'\n  exit 18\nfi\n`, { mode: 0o755 });
  const locations = await paths("uncached");
  const module = new URL("../src/actions/backend.ts", import.meta.url).pathname;
  const script = `const { DockerBackend } = await import(${JSON.stringify(module)}); const backend = new DockerBackend({ image: "alpine:missing-cached-tag", name: "uncached-image" }); try { await backend.prepare(${JSON.stringify(locations)}); process.exitCode = 1; } catch {} finally { await backend.stop(); }`;
  const result = await collectProcess([process.execPath, "-e", script], { env: { ...process.env, PATH: `${root}:${Bun.env.PATH}`, BUHTIG_RUNNER_ALLOW_PULLS: "", BUHTIG_RUNNER_UNSAFE_NETWORK: "" }, signal: AbortSignal.timeout(2000) });
  expect(result.code).toBe(0);
  expect(await Bun.file(marker).exists()).toBe(false);
});

test("Docker cleanup stops waiting for an unresponsive daemon", async () => {
  const root = join(tmp, "cleanup-deadline");
  await mkdir(root);
  await writeFile(join(root, "docker"), "#!/bin/sh\nsleep 11\n", { mode: 0o755 });
  const module = new URL("../src/actions/backend.ts", import.meta.url).pathname;
  const script = `const { DockerBackend } = await import(${JSON.stringify(module)}); const backend = new DockerBackend({ image: "alpine:3.20", name: "unresponsive-cleanup" }); try { await backend.stop(); process.exitCode = 1; } catch (error) { if (error.name !== "TimeoutError") process.exitCode = 2; }`;
  const result = await collectProcess([process.execPath, "-e", script], { env: { ...process.env, PATH: `${root}:${Bun.env.PATH}` }, signal: AbortSignal.timeout(12000) });
  expect(result.code).toBe(0);
}, 13000);

test("repeated cleanup waits share the same completed operation", async () => {
  const root = join(tmp, "cleanup-idempotent");
  await mkdir(root);
  await writeFile(join(root, "docker"), "#!/bin/sh\nsleep 0.5\n", { mode: 0o755 });
  const module = new URL("../src/actions/backend.ts", import.meta.url).pathname;
  const script = `const { DockerBackend } = await import(${JSON.stringify(module)}); const backend = new DockerBackend({ image: "alpine:3.20", name: "repeat-cleanup" }); const start = performance.now(); await backend.stop(); await backend.stop(); if (performance.now() - start > 850) process.exitCode = 1;`;
  const result = await collectProcess([process.execPath, "-e", script], { env: { ...process.env, PATH: `${root}:${Bun.env.PATH}` }, signal: AbortSignal.timeout(2000) });
  expect(result.code).toBe(0);
}, 5000);
