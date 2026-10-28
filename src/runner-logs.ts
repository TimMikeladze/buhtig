const MAX_LINE_BYTES = 8 * 1024;
const MAX_BATCH_BYTES = 512 * 1024;

interface LogOptions {
  intervalMs?: number;
  requestTimeoutMs?: number;
  retryDelayMs?: number;
  maxQueueBytes?: number;
  maxQueueLines?: number;
  onError?: (error: Error) => void;
}

interface QueuedLine {
  line: string;
  stream: "stdout" | "stderr";
  bytes: number;
}

/** Keeps the queued and in-flight bytes until the server acknowledges them. */
export class LogShipper {
  private queue: QueuedLine[] = [];
  private queuedBytes = 0;
  private timer?: ReturnType<typeof setInterval>;
  private sending?: Promise<void>;
  private failure?: Error;
  private stopped = false;

  constructor(private url: string, private token: string, private jobToken: string, private options: LogOptions = {}) {}

  start(): void {
    if (!this.stopped) this.timer ??= setInterval(() => { void this.flush().catch(() => {}); }, this.options.intervalMs ?? 300);
  }

  add(line: string, stream: "stdout" | "stderr"): void {
    if (this.stopped || this.failure) return;
    // Bound before encoding, including inputs from preparation and error messages.
    const encoded = new TextEncoder().encode(line.slice(0, MAX_LINE_BYTES));
    if (encoded.byteLength > MAX_LINE_BYTES || line.length > MAX_LINE_BYTES) {
      line = new TextDecoder().decode(encoded.subarray(0, MAX_LINE_BYTES - 64), { stream: true }) + " [log line truncated]";
    }
    const bytes = Buffer.byteLength(JSON.stringify({ line, stream })) + 1;
    if (this.queue.length >= (this.options.maxQueueLines ?? 4000) || this.queuedBytes + bytes > (this.options.maxQueueBytes ?? 4 * 1024 * 1024)) {
      this.fail(new Error("log queue exceeded its output limit"));
      return;
    }
    this.queue.push({ line, stream, bytes });
    this.queuedBytes += bytes;
  }

  flush(): Promise<void> {
    if (this.sending) return this.sending;
    if (this.failure) return Promise.reject(this.failure);
    if (this.queue.length === 0) return Promise.resolve();
    this.sending = this.drain().catch((error: Error) => { this.fail(error); throw error; }).finally(() => { this.sending = undefined; });
    return this.sending;
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    if (this.options.onError) this.options.onError(error);
    else console.error(`buhtig runner: shipping logs failed: ${error.message}`);
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      if (this.failure) throw this.failure;
      let bytes = 12;
      let count = 0;
      while (count < this.queue.length && count < 500 && bytes + this.queue[count]!.bytes < MAX_BATCH_BYTES) {
        bytes += this.queue[count++]!.bytes;
      }
      const batch = this.queue.slice(0, count);
      const body = JSON.stringify({ lines: batch.map(({ line, stream }) => ({ line, stream })) });
      await this.send(body);
      this.queue.splice(0, count);
      this.queuedBytes -= batch.reduce((sum, line) => sum + line.bytes, 0);
    }
  }

  private async send(body: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let error: Error;
      let retryable = true;
      try {
        const response = await fetch(this.url, {
          method: "POST", headers: { authorization: `Bearer ${this.token}`, "x-buhtig-job-token": this.jobToken, "content-type": "application/json" }, body,
          signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? 10_000),
        });
        void response.body?.cancel().catch(() => {});
        if (response.ok) return;
        retryable = response.status === 429 || response.status >= 500;
        error = new Error(`log upload failed: HTTP ${response.status}`);
      } catch (cause) { error = new Error(`log upload failed: ${(cause as Error).message}`); }
      if (!retryable || attempt >= 2) throw error;
      await Bun.sleep((this.options.retryDelayMs ?? 250) * (attempt + 1));
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    do { await this.flush(); } while (this.queue.length > 0 && !this.failure);
    if (this.failure) throw this.failure;
  }
}
