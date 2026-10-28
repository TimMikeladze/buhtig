import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { buildActionImage } from "../src/actions/backend.ts";
import { resolveAction } from "../src/actions/actions.ts";

const available = (await Bun.spawn(["docker", "info"], { stdout: "ignore", stderr: "ignore" }).exited) === 0;
const dockerTests = available ? describe : describe.skip;
let tmp: string;
const images: string[] = [];
const containers: string[] = [];
let previousAllowBuilds: string | undefined;
beforeEach(() => { previousAllowBuilds = Bun.env.BUHTIG_RUNNER_ALLOW_BUILDS; Bun.env.BUHTIG_RUNNER_ALLOW_BUILDS = "1"; });
afterEach(() => { if (previousAllowBuilds === undefined) delete Bun.env.BUHTIG_RUNNER_ALLOW_BUILDS; else Bun.env.BUHTIG_RUNNER_ALLOW_BUILDS = previousAllowBuilds; });
beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "buhtig-build-boundary-")); });
afterAll(async () => {
  for (const name of containers) await Bun.spawn(["docker", "rm", "-f", name], { stdout: "ignore", stderr: "ignore" }).exited;
  for (const tag of images) await Bun.spawn(["docker", "image", "rm", "-f", tag], { stdout: "ignore", stderr: "ignore" }).exited;
  await rm(tmp, { recursive: true, force: true });
});

function source(dir: string) { return { fileRoot: tmp, relativeDir: relative(tmp, dir) }; }

function image() {
  const tag = `buhtig-build-boundary:${crypto.randomUUID()}`;
  images.push(tag);
  return tag;
}

dockerTests("Docker action build inputs", () => {
  test("a resolved action root cannot be replaced with an outside symlink before building", async () => {
    const workspace = join(tmp, "swap-workspace");
    const actionDir = join(workspace, "action");
    const outside = join(tmp, "swap-outside");
    await mkdir(actionDir, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(actionDir, "action.yml"), "runs:\n  using: docker\n  image: Dockerfile\n");
    await writeFile(join(actionDir, "Dockerfile"), "FROM scratch\n");
    await writeFile(join(outside, "Dockerfile"), "FROM scratch\nLABEL synthetic=outside-context\n");
    const action = await resolveAction("./action", { workspace, cacheDir: join(tmp, "cache") });
    await rename(actionDir, `${actionDir}-old`);
    await symlink(outside, actionDir);
    await expect(buildActionImage(action, "Dockerfile", image())).rejects.toThrow();
  }, 30000);

  test("context file symlinks cannot reach outside the trusted root", async () => {
    const root = join(tmp, "context-symlink");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "Dockerfile"), "FROM scratch\nCOPY . /context\n");
    await writeFile(join(tmp, "synthetic-context-file"), "synthetic outside context\n");
    await symlink(join(tmp, "synthetic-context-file"), join(root, "context-link"));
    await expect(buildActionImage(source(root), "Dockerfile", image())).rejects.toThrow();
  }, 30000);
  test("a nested Dockerfile keeps the action directory as its COPY context", async () => {
    const root = join(tmp, "ordinary");
    await mkdir(join(root, "nested"), { recursive: true });
    const bytes = Buffer.from([0, 255, 128, 65, 10, 13, 192, 193]);
    await writeFile(join(root, "context-input.bin"), bytes);
    await chmod(join(root, "context-input.bin"), 0o751);
    await writeFile(join(root, "nested/Dockerfile"), "FROM scratch\nCOPY context-input.bin /context-input.bin\n");
    const tag = image();
    expect(await buildActionImage(source(root), "nested/Dockerfile", tag)).toBe(tag);
    expect(await Bun.spawn(["docker", "image", "inspect", tag], { stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    const container = `buhtig-build-copy-${crypto.randomUUID()}`;
    containers.push(container);
    expect(await Bun.spawn(["docker", "create", "--name", container, tag, "/unused"], { stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    const extracted = join(tmp, "extracted-context.bin");
    expect(await Bun.spawn(["docker", "cp", `${container}:/context-input.bin`, extracted], { stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    expect(await readFile(extracted)).toEqual(bytes);
    expect((await stat(extracted)).mode & 0o777).toBe(0o751);
  }, 30000);

  test("Dockerfile traversal is rejected before Docker receives the path", async () => {
    const root = join(tmp, "traversal");
    await mkdir(root, { recursive: true });
    await writeFile(join(tmp, "outside.Dockerfile"), "FROM scratch\nLABEL synthetic=outside-action\n");
    await expect(buildActionImage(source(root), "../outside.Dockerfile", image())).rejects.toThrow(/escapes its root/i);
  }, 30000);

  test.each(["leaf", "parent"])("a Dockerfile %s symlink is rejected", async (kind) => {
    const root = join(tmp, `symlink-${kind}`);
    const outside = join(tmp, `outside-${kind}`);
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "Dockerfile"), "FROM scratch\n");
    if (kind === "leaf") await symlink(join(outside, "Dockerfile"), join(root, "Dockerfile"));
    else await symlink(outside, join(root, "nested"));
    await expect(buildActionImage(source(root), kind === "leaf" ? "Dockerfile" : "nested/Dockerfile", image())).rejects.toThrow(/symlink|symbolic|ELOOP/i);
  }, 30000);

  test("a Dockerfile larger than 1 MiB is rejected before building", async () => {
    const root = join(tmp, "oversized");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "Dockerfile"), `${"# comment\n".repeat(120000)}FROM scratch\n`);
    await expect(buildActionImage(source(root), "Dockerfile", image())).rejects.toThrow(/byte limit/i);
  }, 30000);

  test("a Dockerfile FIFO is rejected without waiting for a writer", async () => {
    const root = join(tmp, "fifo");
    await mkdir(root, { recursive: true });
    expect(Bun.spawnSync(["mkfifo", join(root, "Dockerfile")]).exitCode).toBe(0);
    await expect(buildActionImage(source(root), "Dockerfile", image())).rejects.toThrow(/regular file/i);
  }, 5000);

  test("trusted builds keep RUN instructions off the network by default", async () => {
    const previousNetwork = Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK;
    delete Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK;
    try {
      const root = join(tmp, "build-network");
      await mkdir(root);
      await writeFile(join(root, "Dockerfile"), 'FROM alpine:3.20\nRUN test "$(ls /sys/class/net)" = lo\n');
      const tag = image();
      expect(await buildActionImage(source(root), "Dockerfile", tag)).toBe(tag);
    } finally {
      if (previousNetwork === undefined) delete Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK; else Bun.env.BUHTIG_RUNNER_UNSAFE_NETWORK = previousNetwork;
    }
  }, 30000);

  test("cancellation stops a trusted Docker build before it publishes an image", async () => {
    const root = join(tmp, "build-cancel");
    await mkdir(root);
    await writeFile(join(root, "Dockerfile"), "FROM alpine:3.20\nRUN sleep 3\n");
    const tag = image();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 500);
    const started = performance.now();
    try { await expect(buildActionImage(source(root), "Dockerfile", tag, controller.signal)).rejects.toThrow(); }
    finally { clearTimeout(timer); }
    expect(performance.now() - started).toBeLessThan(2000);
    await Bun.sleep(3200);
    expect(await Bun.spawn(["docker", "image", "inspect", tag], { stdout: "ignore", stderr: "ignore" }).exited).not.toBe(0);
  }, 15000);

});
