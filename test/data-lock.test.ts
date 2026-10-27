import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { withDataLock } from "../src/db/lock.ts";
import { makeTempDir } from "./helpers.ts";

test("data locks serialize separate processes", async () => {
  const tmp = await makeTempDir("buhtig-data-lock-");
  try {
    const counter = join(tmp, "counter");
    await Bun.write(counter, "0");
    const module = new URL("../src/db/lock.ts", import.meta.url).href;
    const script = `import { withDataLock } from ${JSON.stringify(module)};
      await withDataLock(${JSON.stringify(tmp)}, 'counter', async () => {
        const value = Number(await Bun.file(${JSON.stringify(counter)}).text());
        await Bun.sleep(30);
        await Bun.write(${JSON.stringify(counter)}, String(value + 1));
      }, { timeoutMs: 3000, pollMs: 5 });`;
    const children = Array.from({ length: 3 }, () => Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" }));
    for (const child of children) {
      const [code, stderr] = await Promise.all([child.exited, child.stderr.text()]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    }
    expect(await Bun.file(counter).text()).toBe("3");
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test("data locks release after a holder exits without cleanup", async () => {
  const tmp = await makeTempDir("buhtig-data-lock-exit-");
  const ready = join(tmp, "ready");
  const module = new URL("../src/db/lock.ts", import.meta.url).href;
  const script = `import { withDataLock } from ${JSON.stringify(module)};
    await withDataLock(${JSON.stringify(tmp)}, 'crash', async () => {
      await Bun.write(${JSON.stringify(ready)}, 'ready');
      await Bun.sleep(60000);
    });`;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  try {
    const end = Date.now() + 3000;
    while (!(await Bun.file(ready).exists()) && Date.now() < end && child.exitCode === null) await Bun.sleep(10);
    expect(await Bun.file(ready).exists()).toBe(true);
    child.kill("SIGKILL");
    await child.exited;
    let acquired = false;
    await withDataLock(tmp, "crash", async () => { acquired = true; }, { timeoutMs: 1000, pollMs: 5 });
    expect(acquired).toBe(true);
  } finally { if (child.exitCode === null) { child.kill("SIGKILL"); await child.exited; } await rm(tmp, { recursive: true, force: true }); }
});

test("a thrown operation releases its lock and contention is bounded", async () => {
  const tmp = await makeTempDir("buhtig-data-lock-error-");
  try {
    await expect(withDataLock(tmp, "operation", async () => { throw new Error("expected fixture failure"); })).rejects.toThrow("expected fixture failure");
    let release!: () => void, ready!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const first = withDataLock(tmp, "operation", async () => { ready(); await held; });
    await started;
    try { await expect(withDataLock(tmp, "operation", async () => {}, { timeoutMs: 30, pollMs: 5 })).rejects.toThrow("Timed out"); }
    finally { release(); await first; }
    expect(await withDataLock(tmp, "operation", async () => "available")).toBe("available");
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
