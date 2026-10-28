/** Bounds are applied before workflow command parsing or secret masking. */
export const MAX_LOG_LINE_BYTES = 8192;
const MAX_JOB_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_JOB_OUTPUT_LINES = 10_000;
const MAX_JOB_COMMANDS = 4096;

export class OutputLimitError extends Error {}

export class OutputBudget {
  private bytes = 0;
  private lines = 0;
  private commands = 0;

  acceptBytes(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > MAX_JOB_OUTPUT_BYTES) throw new OutputLimitError("Job output exceeds the 4 MiB limit");
  }

  acceptLine(command: boolean): void {
    if (++this.lines > MAX_JOB_OUTPUT_LINES) throw new OutputLimitError("Job output exceeds the 10000 line limit");
    if (command && ++this.commands > MAX_JOB_COMMANDS) throw new OutputLimitError("Job output exceeds the 4096 workflow command limit");
  }
}

/** A whole line is withheld until it fits, so a secret can never straddle emitted fragments. */
export async function* boundedLines(stream: ReadableStream<Uint8Array>, budget: OutputBudget): AsyncGenerator<string> {
  const line = new Uint8Array(MAX_LOG_LINE_BYTES);
  let used = 0;
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    budget.acceptBytes(chunk.byteLength);
    let start = 0;
    while (start < chunk.length) {
      const found = chunk.indexOf(10, start);
      const end = found < 0 ? chunk.length : found;
      const length = end - start;
      if (used + length > line.length) throw new OutputLimitError(`Output line exceeds the ${MAX_LOG_LINE_BYTES} byte limit`);
      line.set(chunk.subarray(start, end), used);
      used += length;
      if (found < 0) break;
      yield decoder.decode(line.subarray(0, used)).replace(/\r$/, "");
      used = 0;
      start = end + 1;
    }
  }
  if (used) yield decoder.decode(line.subarray(0, used));
}

export function killProcess(proc: { pid: number; kill(signal: "SIGKILL"): void }): void {
  // Host children run in their own process group; killing only the shell leaves its pipes open.
  if (process.platform !== "win32") {
    try { process.kill(-proc.pid, "SIGKILL"); return; } catch {}
  }
  try { proc.kill("SIGKILL"); } catch {}
}

export function positiveTimeout(value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value * 60_000 > 2_147_483_647) throw new Error("timeout-minutes must be finite, positive, and no greater than 35791 minutes");
  return value * 60_000;
}

/** Collects bounded control-process output and owns its process group until it exits. */
export async function collectProcess(command: string[], opts: { cwd?: string; env?: Record<string, string>; stdin?: string | Uint8Array; signal?: AbortSignal; maxBytes?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  opts.signal?.throwIfAborted();
  const proc = Bun.spawn(command, { cwd: opts.cwd, env: opts.env, stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]), stdout: "pipe", stderr: "pipe", detached: process.platform !== "win32" });
  const abort = () => killProcess(proc);
  opts.signal?.addEventListener("abort", abort, { once: true });
  if (opts.signal?.aborted) abort();
  let bytes = 0;
  const read = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
    const parts: Uint8Array[] = [];
    for await (const chunk of stream) {
      bytes += chunk.byteLength;
      if (bytes > (opts.maxBytes ?? 1024 * 1024)) { killProcess(proc); throw new OutputLimitError("Execution control output exceeds its byte limit"); }
      parts.push(chunk);
    }
    return Buffer.concat(parts).toString("utf8");
  };
  try {
    const [stdout, stderr, code] = await Promise.all([read(proc.stdout), read(proc.stderr), proc.exited]);
    opts.signal?.throwIfAborted();
    return { code, stdout, stderr };
  } finally {
    opts.signal?.removeEventListener("abort", abort);
    killProcess(proc);
    await proc.exited;
  }
}
