import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as files from "node:fs/promises";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfinedBytes, snapshotConfinedTree } from "../src/actions/files.ts";

let tmp: string;
beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "buhtig-context-snapshot-")); });
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

test("private context snapshots preserve raw bytes and executable file modes", async () => {
  const root = join(tmp, "binary-source");
  const destination = join(tmp, "binary-destination");
  await mkdir(join(root, "action/nested"), { recursive: true });
  await mkdir(destination);
  const bytes = Buffer.from([0, 255, 254, 128, 192, 65, 10]);
  await writeFile(join(root, "action/nested/input"), bytes);
  await chmod(join(root, "action/nested/input"), 0o751);
  expect(await readConfinedBytes(root, "action/nested/input", bytes.length)).toEqual(bytes);
  await snapshotConfinedTree(root, "action", destination);
  expect(await readFile(join(destination, "nested/input"))).toEqual(bytes);
  expect((await stat(join(destination, "nested/input"))).mode & 0o777).toBe(0o751);
});

test.each(["leaf", "directory", "fifo"])("context snapshots reject %s paths", async (kind) => {
  const root = join(tmp, `unsafe-${kind}`);
  const destination = join(tmp, `unsafe-output-${kind}`);
  await mkdir(root);
  await mkdir(destination);
  if (kind === "fifo") expect(Bun.spawnSync(["mkfifo", join(root, "entry")]).exitCode).toBe(0);
  else {
    const outside = join(tmp, `unsafe-outside-${kind}`);
    if (kind === "directory") await mkdir(outside); else await writeFile(outside, "synthetic context");
    await symlink(outside, join(root, "entry"));
  }
  await expect(snapshotConfinedTree(root, "", destination)).rejects.toThrow(/bounded regular/);
}, 2000);

test("context copying fails closed when the action directory is swapped during copying", async () => {
  const root = join(tmp, "raced-root");
  const action = join(root, "action");
  const outside = join(tmp, "raced-outside");
  const snapshot = join(tmp, "raced-snapshot");
  await Promise.all([mkdir(action, { recursive: true }), mkdir(outside), mkdir(snapshot)]);
  for (let index = 0; index < 64; index++) {
    await writeFile(join(action, `file-${index}`), "safe context");
    await writeFile(join(outside, `file-${index}`), "synthetic outside context");
  }
  let mutation: Promise<void> | undefined;
  const originalWrite = files.writeFile;
  const copying = spyOn(files, "writeFile").mockImplementation(async (...args) => {
    await originalWrite(...args);
    // Complete the swap after the first copied file, before the next source read.
    if (typeof args[0] === "string" && args[0].startsWith(`${snapshot}/`) && !mutation) {
      mutation = (async () => {
        await rename(action, `${action}-old`);
        await symlink(outside, action);
      })();
      await mutation;
    }
  });
  try {
    await expect(snapshotConfinedTree(root, "action", snapshot)).rejects.toThrow(/Build context/);
    expect(mutation).toBeDefined();
    await mutation;
    for (const file of new Bun.Glob("*").scanSync(snapshot)) expect(await readFile(join(snapshot, file), "utf8")).toBe("safe context");
  } finally { copying.mockRestore(); await mutation; }
});

test.each(["entries", "fileBytes", "totalBytes", "depth"] as const)("context copying enforces its %s bound", async (field) => {
  const root = join(tmp, `bound-${field}`);
  const target = join(tmp, `bound-output-${field}`);
  await mkdir(join(root, "nested"), { recursive: true });
  await mkdir(target);
  await writeFile(join(root, "one"), "one");
  await writeFile(join(root, "nested/two"), "two");
  const limits = { entries: 10, fileBytes: 10, totalBytes: 10, depth: 10, [field]: field === "depth" ? 0 : 2 };
  await expect(snapshotConfinedTree(root, "", target, limits)).rejects.toThrow(/bounded regular/);
});
