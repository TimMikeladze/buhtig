import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

interface LockOptions { timeoutMs?: number; pollMs?: number }

/** A separate SQLite write transaction provides a process-safe lock released automatically on exit. */
export async function withDataLock<T>(dataDir: string, name: string, work: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(name)) throw new Error("Invalid data lock name");
  const timeoutMs = options.timeoutMs ?? 12 * 60_000;
  const pollMs = options.pollMs ?? 20;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(pollMs) || pollMs <= 0) throw new Error("Invalid data lock timing");
  const directory = join(dataDir, ".locks");
  await mkdir(directory, { recursive: true });
  const db = new Database(join(directory, `${name}.sqlite`), { create: true, strict: true });
  let acquired = false;
  try {
    db.run("PRAGMA busy_timeout = 0");
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      try { db.run("BEGIN IMMEDIATE"); acquired = true; break; }
      catch (err) {
        const error = err as { code?: string; errno?: number };
        if (error.code !== "SQLITE_BUSY" && error.errno !== 5) throw err;
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for data lock ${name}`);
        await Bun.sleep(Math.min(pollMs, Math.max(1, deadline - performance.now())));
      }
    }
    return await work();
  } finally {
    try { if (acquired) db.run("ROLLBACK"); } finally { db.close(); }
  }
}
