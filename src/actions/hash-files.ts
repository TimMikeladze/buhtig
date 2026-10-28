import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { listConfinedEntries, readConfinedBytes } from "./files.ts";

export interface HashFilesLimits {
  fileBytes: number;
  totalBytes: number;
  entries: number;
  reads: number;
  depth: number;
  calls: number;
  timeoutMs: number;
}

export const HASH_FILES_LIMITS: Readonly<HashFilesLimits> = {
  fileBytes: 8 * 1024 ** 2,
  totalBytes: 32 * 1024 ** 2,
  entries: 10_000,
  reads: 10_000,
  depth: 64,
  calls: 64,
  timeoutMs: 5_000,
};

function compilePatterns(patterns: string[]): Bun.Glob[] {
  if (!patterns.length || patterns.length > 255) throw new Error("hashFiles exceeds its pattern count limit");
  let bytes = 0;
  return patterns.map(pattern => {
    bytes += Buffer.byteLength(pattern);
    if (pattern.length > 4096 || bytes > 16 * 1024) throw new Error("hashFiles exceeds its pattern size limit");
    if (!pattern || isAbsolute(pattern) || /^[A-Za-z]:/.test(pattern) || pattern.includes("\\") || pattern.includes("\0") || pattern.split("/").includes("..")) {
      throw new Error("hashFiles patterns must stay inside the workspace");
    }
    return new Bun.Glob(pattern.replace(/^(?:\.\/)+/, ""));
  });
}

/** One condition shares its quotas, cancellation and deadline across all hash calls. */
export class HashFilesContext {
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout>;
  private deadline: number;
  private calls = 0;
  private entries = 0;
  private reads = 0;
  private bytes = 0;
  private abort = () => this.controller.abort(this.externalSignal?.reason);

  constructor(private workspace: string, private limits: Readonly<HashFilesLimits> = HASH_FILES_LIMITS, private externalSignal?: AbortSignal) {
    for (const key of Object.keys(HASH_FILES_LIMITS) as (keyof HashFilesLimits)[]) {
      if (!Number.isSafeInteger(limits[key]) || limits[key] < 0 || limits[key] > HASH_FILES_LIMITS[key]) throw new RangeError(`Invalid hashFiles ${key} limit`);
    }
    this.deadline = performance.now() + limits.timeoutMs;
    this.timer = setTimeout(() => this.controller.abort(new Error("hashFiles deadline exceeded")), limits.timeoutMs);
    externalSignal?.addEventListener("abort", this.abort, { once: true });
    if (externalSignal?.aborted) this.abort();
  }

  close(): void {
    clearTimeout(this.timer);
    this.externalSignal?.removeEventListener("abort", this.abort);
  }

  private check(): void {
    if (performance.now() >= this.deadline && !this.controller.signal.aborted) this.controller.abort(new Error("hashFiles deadline exceeded"));
    this.controller.signal.throwIfAborted();
  }

  async hash(patterns: string[]): Promise<string> {
    this.check();
    if (++this.calls > this.limits.calls) throw new Error("hashFiles exceeds its call limit");
    const work = this.compute(patterns);
    const signal = this.controller.signal;
    // Reject promptly while a pending filesystem operation unwinds and closes its descriptors.
    return new Promise<string>((resolve, reject) => {
      const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      work.then(value => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      }, error => {
        signal.removeEventListener("abort", abort);
        reject(error);
      });
    });
  }

  private async compute(patterns: string[]): Promise<string> {
    const globs = compilePatterns(patterns);
    const selected = new Set<string>();
    const signal = this.controller.signal;
    const walk = async (directory: string, depth: number): Promise<void> => {
      this.check();
      if (depth > this.limits.depth) throw new Error("hashFiles exceeds its depth limit");
      const entries = await listConfinedEntries(this.workspace, directory, this.limits.entries - this.entries, signal);
      this.check();
      this.entries += entries.length;
      for (const entry of entries) {
        this.check();
        const path = directory ? `${directory}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(path, depth + 1);
        } else if (globs.some(glob => { this.check(); return glob.match(path); })) {
          if (!entry.isFile()) throw new Error("hashFiles requires matched regular files without symlinks");
          selected.add(path);
        }
      }
    };
    await walk("", 0);
    const outer = createHash("sha256");
    for (const path of [...selected].sort()) {
      this.check();
      if (++this.reads > this.limits.reads) throw new Error("hashFiles exceeds its file read limit");
      const contents = await readConfinedBytes(this.workspace, path, Math.min(this.limits.fileBytes, this.limits.totalBytes - this.bytes), signal);
      this.check();
      this.bytes += contents.length;
      outer.update(createHash("sha256").update(contents).digest());
    }
    this.check();
    return selected.size ? outer.digest("hex") : "";
  }
}
