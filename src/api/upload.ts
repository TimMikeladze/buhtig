import { constants } from "node:fs";
import { copyFile, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { HTTPException } from "hono/http-exception";

const uploads = new Map<string, Promise<unknown>>();

export function uploadInProgress(path: string): boolean { return uploads.has(resolve(path)); }

export interface UploadBudget {
  reserve(bytes: number): void;
  validate?(): void;
}

/** Serializes writes and finalization of one blob, including block and range uploads. */
export async function withUploadLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  key = resolve(key);
  const previous = uploads.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(work);
  uploads.set(key, pending);
  try { return await pending; } finally { if (uploads.get(key) === pending) uploads.delete(key); }
}

async function writeStream(body: ReadableStream<Uint8Array> | null, path: string, limit: number, offset = 0, truncate = true, budget?: UploadBudget): Promise<number> {
  const handle = await open(path, truncate ? "w" : "r+");
  let size = 0;
  try {
    if (body) for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > limit) throw new HTTPException(413, { message: "Upload exceeds the byte limit" });
      budget?.reserve(chunk.byteLength);
      let written = 0;
      while (written < chunk.byteLength) written += (await handle.write(chunk, written, chunk.byteLength - written, offset + size - chunk.byteLength + written)).bytesWritten;
    }
  } finally { await handle.close(); }
  return size;
}

/** Only a completely received, bounded body replaces the destination. */
export async function streamToFile(body: ReadableStream<Uint8Array> | null, path: string, limit: number, expectedBytes?: number, budget?: UploadBudget): Promise<number> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.upload-${crypto.randomUUID()}`;
  try {
    const size = await writeStream(body, temporary, limit, 0, true, budget);
    if (expectedBytes !== undefined && size !== expectedBytes) throw new HTTPException(400, { message: "Upload length does not match Content-Range" });
    budget?.validate?.();
    await rename(temporary, path);
    return size;
  } finally { await rm(temporary, { force: true }); }
}

export async function combineFiles(paths: string[], destination: string, limit: number, budget?: UploadBudget): Promise<number> {
  async function* chunks() {
    for (const path of paths) for await (const chunk of Bun.file(path).stream()) yield chunk;
  }
  const iterator = chunks();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close(); else controller.enqueue(next.value);
      } catch (error) { controller.error(error); }
    },
    async cancel() { await iterator.return(undefined); },
  });
  return streamToFile(stream, destination, limit, undefined, budget);
}

export async function writeFileRange(body: ReadableStream<Uint8Array> | null, destination: string, offset: number, length: number, limit: number, budget?: UploadBudget): Promise<void> {
  const chunk = `${destination}.chunk-${crypto.randomUUID()}`;
  const temporary = `${destination}.range-${crypto.randomUUID()}`;
  try {
    await streamToFile(body, chunk, Math.min(limit - offset, length + 1), length, budget);
    const previousSize = await stat(destination).then((entry) => entry.size, (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return 0;
    });
    budget?.reserve(Math.max(previousSize, offset + length));
    await copyFile(destination, temporary, constants.COPYFILE_FICLONE).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      await Bun.write(temporary, "");
    });
    await writeStream(Bun.file(chunk).stream(), temporary, length, offset, false);
    budget?.validate?.();
    await rename(temporary, destination);
  } finally { await Promise.all([rm(chunk, { force: true }), rm(temporary, { force: true })]); }
}

export async function boundedText(body: ReadableStream<Uint8Array> | null, limit: number): Promise<string> {
  const decoder = new TextDecoder();
  let text = "", size = 0;
  if (body) for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > limit) throw new HTTPException(413, { message: "Request body exceeds the byte limit" });
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
