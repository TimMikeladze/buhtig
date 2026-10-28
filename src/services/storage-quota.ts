import type { Database } from "bun:sqlite";
import { lstat, opendir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { HTTPException } from "hono/http-exception";
import type { UploadBudget } from "../api/upload.ts";

export const DEFAULT_REPO_QUOTA_BYTES = 1024 ** 3;
export const DEFAULT_TOTAL_QUOTA_BYTES = 5 * 1024 ** 3;
export const BLOB_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const idPattern = new RegExp(`^(${BLOB_ID})(?:\\.(blocks|(?:upload|chunk|range)-${BLOB_ID}))?$`);
const roots = new WeakMap<Database, string>();

function quota(name: string, fallback: number): number {
  const value = Number(Bun.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function storageDataDir(db: Database, dataDir?: string): string {
  if (dataDir !== undefined) roots.set(db, resolve(dataDir));
  const known = roots.get(db);
  if (known) return known;
  if (db.filename && db.filename !== ":memory:") return dirname(resolve(db.filename));
  throw new Error("Actions storage requires its data directory");
}

async function ordinaryDirectory(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  return !!info?.isDirectory() && !info.isSymbolicLink();
}

export async function safeBlobPath(dataDir: string, path: string, repoId: number): Promise<boolean> {
  const root = resolve(dataDir, "actions-blobs");
  if (!new RegExp(`^${BLOB_ID}$`).test(path.slice(path.lastIndexOf("/") + 1))) return false;
  if (resolve(path) !== join(root, String(repoId), "artifacts", path.slice(path.lastIndexOf("/") + 1)) &&
      resolve(path) !== join(root, String(repoId), "caches", path.slice(path.lastIndexOf("/") + 1))) return false;
  for (const parent of [root, dirname(dirname(path)), dirname(path)]) {
    const info = await lstat(parent).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (info && (!info.isDirectory() || info.isSymbolicLink())) return false;
  }
  const file = await lstat(path).catch(() => null);
  const blocks = await lstat(`${path}.blocks`).catch(() => null);
  return (!file || file.isFile() && !file.isSymbolicLink()) && (!blocks || blocks.isDirectory() && !blocks.isSymbolicLink());
}

export interface StoredFile { path: string; basePath: string | null; repoId: number; size: number; mtimeMs: number; temporary: boolean }

/** Fixed directory depth; symlinks and unexpected directories are never followed. */
export async function* storedFiles(dataDir: string, maxEntries = Infinity): AsyncGenerator<StoredFile> {
  const root = resolve(dataDir, "actions-blobs");
  if (!await ordinaryDirectory(root)) return;
  let visited = 0;
  const repos = await opendir(root);
  for await (const repo of repos) {
    if (++visited > maxEntries) return;
    if (!repo.isDirectory() || !/^[1-9]\d*$/.test(repo.name)) continue;
    const repoId = Number(repo.name);
    if (!Number.isSafeInteger(repoId)) continue;
    for (const kind of ["artifacts", "caches"]) {
      const folder = join(root, repo.name, kind);
      if (!await ordinaryDirectory(folder)) continue;
      const entries = await opendir(folder);
      for await (const entry of entries) {
        if (++visited > maxEntries) return;
        const path = join(folder, entry.name);
        const match = idPattern.exec(entry.name);
        const basePath = match ? join(folder, match[1]!) : null;
        if (entry.isFile()) {
          const info = await lstat(path).catch(() => null);
          if (info?.isFile()) yield { path, basePath, repoId, size: info.size, mtimeMs: info.mtimeMs, temporary: !!match?.[2] };
        } else if (entry.isDirectory() && match?.[2] === "blocks") {
          const blocks = await opendir(path);
          for await (const block of blocks) {
            if (++visited > maxEntries) return;
            if (!block.isFile()) continue;
            const blockPath = join(path, block.name);
            const info = await lstat(blockPath).catch(() => null);
            if (info?.isFile()) yield { path: blockPath, basePath, repoId, size: info.size, mtimeMs: info.mtimeMs,
              temporary: new RegExp(`^[a-f0-9]{64}\\.upload-${BLOB_ID}$`).test(block.name) };
          }
        }
      }
    }
  }
}

interface Usage { total: number; repos: Map<number, number>; blobs: Map<string, number> }
const ledgers = new Map<string, Promise<Usage>>();

async function usage(dataDir: string): Promise<Usage> {
  const root = resolve(dataDir);
  let pending = ledgers.get(root);
  if (!pending) {
    pending = (async () => {
      const ledger: Usage = { total: 0, repos: new Map(), blobs: new Map() };
      for await (const file of storedFiles(root)) {
        ledger.total += file.size;
        ledger.repos.set(file.repoId, (ledger.repos.get(file.repoId) ?? 0) + file.size);
        if (file.basePath && (!file.temporary || dirname(file.path).endsWith(".blocks"))) {
          ledger.blobs.set(file.basePath, (ledger.blobs.get(file.basePath) ?? 0) + file.size);
        }
      }
      return ledger;
    })();
    ledgers.set(root, pending);
    pending.catch(() => { if (ledgers.get(root) === pending) ledgers.delete(root); });
  }
  return pending;
}

async function blobSize(path: string): Promise<number> {
  const info = await lstat(path).catch(() => null);
  let bytes = info?.isFile() && !info.isSymbolicLink() ? info.size : 0;
  if (await ordinaryDirectory(`${path}.blocks`)) {
    const blocks = await opendir(`${path}.blocks`);
    for await (const block of blocks) if (block.isFile()) bytes += (await lstat(join(`${path}.blocks`, block.name))).size;
  }
  return bytes;
}

function adjust(ledger: Usage, repoId: number, bytes: number): void {
  ledger.total += bytes;
  ledger.repos.set(repoId, (ledger.repos.get(repoId) ?? 0) + bytes);
}

/** Call under the blob's upload lock. Reservations include old files until atomic replacement finishes. */
export async function withStorageBudget<T>(db: Database, dataDir: string, repoId: number, path: string,
  work: (budget: UploadBudget) => Promise<T>, validate?: () => void): Promise<T> {
  path = resolve(path);
  storageDataDir(db, dataDir);
  if (!await safeBlobPath(dataDir, path, repoId)) throw new HTTPException(409, { message: "Invalid Actions storage path" });
  const ledger = await usage(dataDir);
  const before = await blobSize(path);
  adjust(ledger, repoId, before - (ledger.blobs.get(path) ?? 0));
  ledger.blobs.set(path, before);
  let reserved = 0;
  try {
    return await work({ validate, reserve(bytes) {
      if (ledger.total + bytes > quota("BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES", DEFAULT_TOTAL_QUOTA_BYTES) ||
          (ledger.repos.get(repoId) ?? 0) + bytes > quota("BUHTIG_ACTIONS_REPO_QUOTA_BYTES", DEFAULT_REPO_QUOTA_BYTES)) {
        throw new HTTPException(413, { message: "Actions storage quota exceeded" });
      }
      adjust(ledger, repoId, bytes);
      reserved += bytes;
    } });
  } finally {
    const after = await blobSize(path);
    adjust(ledger, repoId, after - before - reserved);
    ledger.blobs.set(path, after);
  }
}

/** Files left by crashes have no live reservation but still count toward the disk budget. */
export async function releaseOrphanBytes(dataDir: string, file: StoredFile): Promise<void> {
  const ledger = await usage(dataDir);
  adjust(ledger, file.repoId, -file.size);
  if (file.basePath && (!file.temporary || dirname(file.path).endsWith(".blocks"))) {
    ledger.blobs.set(file.basePath, Math.max(0, (ledger.blobs.get(file.basePath) ?? 0) - file.size));
  }
}

export async function prepareStorageQuota(db: Database, dataDir: string): Promise<void> {
  storageDataDir(db, dataDir);
  await usage(dataDir);
}
