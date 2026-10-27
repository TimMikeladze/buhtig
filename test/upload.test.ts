import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { combineFiles, streamToFile, writeFileRange } from "../src/api/upload.ts";
let dir: string;
const body = (value: string) => new Blob([value]).stream();
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "buhtig-upload-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
test("oversized and interrupted streams preserve the previous blob and remove temporary files", async () => {
  const path = join(dir, "atomic");
  await Bun.write(path, "original");
  await expect(streamToFile(body("12345"), path, 4)).rejects.toMatchObject({ status: 413 });
  const interrupted = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.error(new Error("interrupted")); } });
  await expect(streamToFile(interrupted, path, 4)).rejects.toThrow("interrupted");
  expect(await Bun.file(path).text()).toBe("original");
  expect(await readdir(dir)).toEqual(["atomic"]);
});
test("range retries preserve other ranges and malformed lengths cannot publish", async () => {
  const path = join(dir, "ranges");
  await writeFileRange(body("hello"), path, 0, 5, 10);
  await writeFileRange(body("world"), path, 5, 5, 10);
  await writeFileRange(body("HELLO"), path, 0, 5, 10);
  expect(await Bun.file(path).text()).toBe("HELLOworld");
  await expect(writeFileRange(body("bad"), path, 0, 5, 10)).rejects.toMatchObject({ status: 400 });
  expect(await Bun.file(path).text()).toBe("HELLOworld");
});
test("block concatenation counts repeated blocks and replaces only after success", async () => {
  const part = join(dir, "part"), path = join(dir, "assembled");
  await Bun.write(part, "12345");
  await Bun.write(path, "original");
  await expect(combineFiles([part, part], path, 8)).rejects.toMatchObject({ status: 413 });
  expect(await Bun.file(path).text()).toBe("original");
  await combineFiles([part, part], path, 10);
  expect(await Bun.file(path).text()).toBe("1234512345");
});
