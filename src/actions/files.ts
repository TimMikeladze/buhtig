import { constants } from "node:fs";
import { chmod, mkdir, open, opendir, realpath, writeFile, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

function fileSegments(path: string): string[] {
  const segments = path.split("/");
  if (isAbsolute(path) || path.includes("\\") || segments.some((part) => !part || part === "." || part === ".." || part.includes("\0"))) {
    throw new Error("File path escapes its root");
  }
  return segments;
}

async function openChecked(path: string, flags: number, signal?: AbortSignal): Promise<FileHandle> {
  signal?.throwIfAborted();
  const file = await open(path, flags);
  if (signal?.aborted) {
    await file.close();
    signal.throwIfAborted();
  }
  return file;
}

/** Open each untrusted component without following links, including during concurrent renames. */
async function openConfined(root: string, path: string, wantDirectory = false, signal?: AbortSignal): Promise<FileHandle> {
  signal?.throwIfAborted();
  const segments = wantDirectory && path === "" ? [] : fileSegments(path);
  const canonical = await realpath(root);
  signal?.throwIfAborted();
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  if (process.platform === "darwin") {
    // Darwin's open(2) rejects symlinks in every component atomically; /dev/fd cannot walk directories.
    const O_NOFOLLOW_ANY = 0x20000000;
    // O_NOFOLLOW_ANY and O_NOFOLLOW are mutually exclusive on Darwin.
    return openChecked(join(canonical, ...segments), constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY | (wantDirectory ? constants.O_DIRECTORY : 0), signal);
  }
  if (process.platform !== "linux") throw new Error("Confined file reads require Linux or macOS");
  let directory = await openChecked(canonical, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW, signal);
  if (!segments.length) return directory;
  try {
    for (const part of segments.slice(0, -1)) {
      const child = await openChecked(`/proc/self/fd/${directory.fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW, signal);
      await directory.close();
      directory = child;
    }
    return await openChecked(`/proc/self/fd/${directory.fd}/${segments.at(-1)}`, flags | (wantDirectory ? constants.O_DIRECTORY : 0), signal);
  } finally { await directory.close(); }
}

async function readConfinedFile(root: string, relativePath: string, maxBytes: number, signal?: AbortSignal): Promise<{ bytes: Buffer; mode: number }> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("File byte limit must be a nonnegative integer");
  const file = await openConfined(root, relativePath, false, signal);
  try {
    const info = await file.stat();
    signal?.throwIfAborted();
    if (!info.isFile()) throw new Error("Metadata must be a regular file");
    if (info.size > maxBytes) throw new Error(`File exceeds ${maxBytes} byte limit`);
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      signal?.throwIfAborted();
      const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes - size + 1));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      signal?.throwIfAborted();
      if (!bytesRead) break;
      size += bytesRead;
      if (size > maxBytes) throw new Error(`File exceeds ${maxBytes} byte limit`);
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return { bytes: Buffer.concat(chunks, size), mode: info.mode & 0o777 };
  } finally { await file.close(); }
}

/** Bounded raw reads preserve binary build inputs. Missing paths retain their ENOENT error. */
export async function readConfinedBytes(root: string, relativePath: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  return (await readConfinedFile(root, relativePath, maxBytes, signal)).bytes;
}

/** Bounded UTF-8 reads from regular files only. Missing paths retain their ENOENT error. */
export async function readConfinedText(root: string, relativePath: string, maxBytes: number): Promise<string> {
  return (await readConfinedBytes(root, relativePath, maxBytes)).toString("utf8");
}

export interface ContextLimits { entries: number; fileBytes: number; totalBytes: number; depth: number }
const CONTEXT_LIMITS: ContextLimits = { entries: 10_000, fileBytes: 64 * 1024 ** 2, totalBytes: 256 * 1024 ** 2, depth: 64 };

/** Enumerations never authorize reads; every copied file is opened beneath the original root. */
export async function listConfinedEntries(root: string, path: string, maxEntries: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const directory = await openConfined(root, path, true, signal);
  try {
    const expected = await directory.stat();
    signal?.throwIfAborted();
    const validate = async () => {
      const current = await openConfined(root, path, true, signal);
      try {
        const info = await current.stat();
        signal?.throwIfAborted();
        if (info.dev !== expected.dev || info.ino !== expected.ino) throw new Error("Build context directory changed");
      } finally { await current.close(); }
    };
    // Darwin cannot enumerate /dev/fd directories. Validate its path before and after
    // enumeration; all contents are independently opened without following links.
    const handle = await opendir(process.platform === "linux" ? `/proc/self/fd/${directory.fd}` : join(root, path), { bufferSize: 32 });
    try {
      signal?.throwIfAborted();
      await validate();
      const entries = [];
      for (;;) {
        signal?.throwIfAborted();
        const entry = await handle.read();
        signal?.throwIfAborted();
        if (!entry) break;
        if (entries.length >= maxEntries) throw new Error("Directory exceeds its entry limit");
        entries.push(entry);
      }
      await validate();
      return entries;
    } finally { await handle.close(); }
  } finally { await directory.close(); }
}

/** Copy to a private destination without giving Docker paths inside a workflow-writable mount. */
export async function snapshotConfinedTree(root: string, relativeDir: string, destination: string, limits: ContextLimits = CONTEXT_LIMITS, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const canonical = await realpath(root);
  let entries = 0, bytes = 0;
  const copy = async (source: string, target: string, depth: number): Promise<void> => {
    signal?.throwIfAborted();
    if (depth > limits.depth) throw new Error("Build context exceeds its depth limit");
    for (const entry of await listConfinedEntries(canonical, source, limits.entries - entries, signal)) {
      signal?.throwIfAborted();
      if (entry.name === ".git") continue;
      if (++entries > limits.entries) throw new Error("Build context exceeds its entry limit");
      fileSegments(entry.name);
      const path = source ? `${source}/${entry.name}` : entry.name;
      const output = join(target, entry.name);
      if (entry.isDirectory()) {
        await mkdir(output, { mode: 0o755 });
        await copy(path, output, depth + 1);
      } else if (entry.isFile()) {
        const file = await readConfinedFile(canonical, path, Math.min(limits.fileBytes, limits.totalBytes - bytes), signal);
        bytes += file.bytes.length;
        signal?.throwIfAborted();
        await writeFile(output, file.bytes, { flag: "wx", mode: file.mode });
        await chmod(output, file.mode);
      } else throw new Error("Build context requires regular files and directories");
    }
  };
  try { await copy(relativeDir, destination, 0); }
  catch (error) { signal?.throwIfAborted(); throw new Error("Build context must be bounded regular files and directories without symlinks; its source may have changed"); }
}
