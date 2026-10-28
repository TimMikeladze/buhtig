/**
 * Artifacts and caches: the blobs a workflow hands to the next job, or to the next run.
 *
 * The protocols are not ours — `actions/upload-artifact`, `actions/download-artifact` and
 * `actions/cache` hard-code them — so this is the storage and policy underneath the shapes in
 * `api/actions-results.ts`. Blobs live beside the repos under `<data>/actions-blobs`; the database
 * holds only metadata and a path.
 *
 * Cache scoping follows GitHub: a run reads entries written on its own ref, and entries written on
 * the repo's default branch, and writes only to its own ref. Restore keys match by prefix, newest
 * first.
 */
import type { Database } from "bun:sqlite";
import { createHmac, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ServiceError } from "./errors.ts";
import { uploadInProgress, withUploadLock } from "../api/upload.ts";
import { secretKey } from "./secrets.ts";
import { prepareStorageQuota, releaseOrphanBytes, safeBlobPath, storageDataDir, storedFiles, withStorageBudget, type StoredFile } from "./storage-quota.ts";

export const DEFAULT_RETENTION_DAYS = 90;
export const CACHE_IDLE_DAYS = 7;
/** A single artifact or cache entry is capped, so one workflow cannot fill the disk by itself. */
export const MAX_BLOB_BYTES = 10 * 1024 * 1024 * 1024;

export const BLOB_URL_TTL_MS = 60 * 60_000;

export function blobByteLimit(): number {
  const configured = Number(Bun.env.BUHTIG_MAX_BLOB_BYTES);
  return Number.isSafeInteger(configured) && configured > 0 ? Math.min(configured, MAX_BLOB_BYTES) : MAX_BLOB_BYTES;
}

export function cacheReservation(db: Database, id: number): string | null {
  return db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(`actions_cache_owner:${id}`)?.value ?? null;
}

export interface ArtifactRow {
  id: number;
  run_id: number;
  repo_id: number;
  name: string;
  path: string;
  size: number;
  digest: string | null;
  finalized: number;
  expires_at: string;
  created_at: string;
}

export interface CacheRow {
  id: number;
  repo_id: number;
  scope: string;
  key: string;
  version: string;
  path: string;
  size: number;
  finalized: number;
  created_at: string;
  last_used_at: string;
}

export function blobRoot(dataDir: string): string {
  return join(dataDir, "actions-blobs");
}

function blobPath(dataDir: string, repoId: number, kind: "artifacts" | "caches", id: string): string {
  return join(blobRoot(dataDir), String(repoId), kind, id);
}

/**
 * Signs the upload and download URLs the runner is handed. The signature carries what it grants, so
 * a leaked URL cannot be edited into one for another blob, and nothing has to be stored to check it.
 */
export function signBlobUrl(db: Database, subject: string): string {
  return createHmac("sha256", Buffer.from(secretKey(db))).update(subject).digest("base64url");
}

export function verifyBlobUrl(db: Database, subject: string, signature: string): boolean {
  const expected = Buffer.from(signBlobUrl(db, subject));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function createArtifact(
  db: Database,
  dataDir: string,
  input: { runId: number; repoId: number; name: string; retentionDays?: number },
): Promise<ArtifactRow> {
  storageDataDir(db, dataDir);
  const days = Math.min(Math.max(input.retentionDays ?? DEFAULT_RETENTION_DAYS, 1), 400);
  const expires = new Date(Date.now() + days * 86_400_000).toISOString();
  const id = crypto.randomUUID();
  const path = blobPath(dataDir, input.repoId, "artifacts", id);
  await mkdir(join(path, ".."), { recursive: true });
  const existing = getArtifactByName(db, input.runId, input.name);
  if (existing) throw new ServiceError("conflict", "An artifact with that name already exists in this run");
  return db
    .query<ArtifactRow, [number, number, string, string, string]>(
      "INSERT INTO actions_artifacts (run_id, repo_id, name, path, expires_at) VALUES (?, ?, ?, ?, ?) RETURNING *",
    )
    .get(input.runId, input.repoId, input.name, path, expires) as ArtifactRow;
}

export function getArtifact(db: Database, id: number): ArtifactRow | null {
  return db.query<ArtifactRow, [number]>("SELECT * FROM actions_artifacts WHERE id = ?").get(id);
}

export function getArtifactByName(db: Database, runId: number, name: string): ArtifactRow | null {
  return db.query<ArtifactRow, [number, string]>("SELECT * FROM actions_artifacts WHERE run_id = ? AND name = ?").get(runId, name);
}

export function listArtifacts(db: Database, runId: number, name?: string): ArtifactRow[] {
  return name
    ? db.query<ArtifactRow, [number, string]>("SELECT * FROM actions_artifacts WHERE run_id = ? AND name = ? AND finalized = 1 ORDER BY id").all(runId, name)
    : db.query<ArtifactRow, [number]>("SELECT * FROM actions_artifacts WHERE run_id = ? AND finalized = 1 ORDER BY id").all(runId);
}

export function listRepoArtifacts(db: Database, repoId: number, limit = 30, offset = 0): ArtifactRow[] {
  return db
    .query<ArtifactRow, [number, number, number]>("SELECT * FROM actions_artifacts WHERE repo_id = ? AND finalized = 1 ORDER BY id DESC LIMIT ? OFFSET ?")
    .all(repoId, limit, offset);
}

export async function finalizeArtifact(db: Database, artifact: ArtifactRow, digest?: string): Promise<ArtifactRow> {
  const size = await stat(artifact.path).then((s) => s.size).catch(() => 0);
  return db
    .query<ArtifactRow, [number, string | null, number]>("UPDATE actions_artifacts SET finalized = 1, size = ?, digest = ? WHERE id = ? RETURNING *")
    .get(size, digest ?? null, artifact.id) as ArtifactRow;
}

export async function deleteArtifact(db: Database, artifact: ArtifactRow): Promise<void> {
  await deleteBlob(db, artifact, "artifacts");
}

/** A run writes cache entries on its own ref only. */
export function cacheScope(ref: string): string {
  return ref;
}

/** A run reads its own ref's entries and the default branch's, in that order — GitHub's rule. */
export function cacheScopes(ref: string, defaultBranch: string): string[] {
  const fallback = `refs/heads/${defaultBranch}`;
  return ref === fallback ? [fallback] : [ref, fallback];
}

export async function reserveCache(
  db: Database,
  dataDir: string,
  input: { repoId: number; scope: string; key: string; version: string; reservation: string },
): Promise<CacheRow> {
  storageDataDir(db, dataDir);
  const find = () => db.query<CacheRow, [number, string, string, string]>("SELECT * FROM actions_caches WHERE repo_id = ? AND scope = ? AND key = ? AND version = ?")
    .get(input.repoId, input.scope, input.key, input.version);
  const reuse = (existing: CacheRow) => withUploadLock(existing.path, async () => {
    const current = getCache(db, existing.id);
    if (!current) throw new ServiceError("not_found", "Cache reservation no longer exists");
    if (current.finalized) return current;
    const owner = cacheReservation(db, current.id);
    if (owner === input.reservation) return current;
    const match = owner && /^(\d+):(.+)$/.exec(owner);
    const previousJob = match && db.query<{ status: string; token_hash: string | null; lease_expires_at: string | null }, [number]>(
      "SELECT status, token_hash, lease_expires_at FROM workflow_jobs WHERE id = ?",
    ).get(Number(match[1]));
    if (!match || (previousJob && previousJob.token_hash === match[2] && previousJob.status === "in_progress" && Date.parse(previousJob.lease_expires_at ?? "") > Date.now())) {
      throw new ServiceError("conflict", "This cache entry is reserved by another job");
    }
    const path = blobPath(dataDir, input.repoId, "caches", crypto.randomUUID());
    const reclaimed = db.transaction(() => {
      const row = db.query<CacheRow, [string, number]>("UPDATE actions_caches SET path = ?, size = 0 WHERE id = ? AND finalized = 0 RETURNING *").get(path, current.id) as CacheRow;
      db.query("UPDATE settings SET value = ? WHERE key = ?").run(input.reservation, `actions_cache_owner:${current.id}`);
      return row;
    })();
    await withStorageBudget(db, dataDir, current.repo_id, current.path, async () => {
      await Promise.all([rm(current.path, { force: true }), rm(`${current.path}.blocks`, { recursive: true, force: true })]);
    });
    return reclaimed;
  });
  const existing = find();
  if (existing) return reuse(existing);
  const path = blobPath(dataDir, input.repoId, "caches", crypto.randomUUID());
  await mkdir(join(path, ".."), { recursive: true });
  const entry = db.transaction(() => {
    const concurrent = find();
    if (concurrent) return concurrent;
    const row = db.query<CacheRow, [number, string, string, string, string]>(
      "INSERT INTO actions_caches (repo_id, scope, key, version, path) VALUES (?, ?, ?, ?, ?) RETURNING *",
    ).get(input.repoId, input.scope, input.key, input.version, path) as CacheRow;
    db.query("INSERT INTO settings (key, value) VALUES (?, ?)").run(`actions_cache_owner:${row.id}`, input.reservation);
    return row;
  })();
  return entry.path === path ? entry : reuse(entry);
}

export function getCache(db: Database, id: number): CacheRow | null {
  return db.query<CacheRow, [number]>("SELECT * FROM actions_caches WHERE id = ?").get(id);
}

export async function finalizeCache(db: Database, entry: CacheRow): Promise<CacheRow> {
  const size = await stat(entry.path).then((s) => s.size).catch(() => 0);
  return db.query<CacheRow, [number, number]>("UPDATE actions_caches SET finalized = 1, size = ? WHERE id = ? RETURNING *").get(size, entry.id) as CacheRow;
}

/**
 * Cache lookup: the primary key exactly, then each restore key as a prefix, newest first, and
 * always the run's own scope before the default branch's.
 */
export function lookupCache(db: Database, repoId: number, scopes: string[], version: string, keys: string[]): CacheRow | null {
  for (const scope of scopes) {
    const exact = db
      .query<CacheRow, [number, string, string, string]>(
        "SELECT * FROM actions_caches WHERE repo_id = ? AND scope = ? AND key = ? AND version = ? AND finalized = 1",
      )
      .get(repoId, scope, keys[0] ?? "", version);
    if (exact) return touchCache(db, exact);
  }
  for (const prefix of keys) {
    for (const scope of scopes) {
      const hit = db
        .query<CacheRow, [number, string, string, string]>(
          "SELECT * FROM actions_caches WHERE repo_id = ? AND scope = ? AND version = ? AND key LIKE ? || '%' AND finalized = 1 ORDER BY id DESC LIMIT 1",
        )
        .get(repoId, scope, version, prefix);
      if (hit) return touchCache(db, hit);
    }
  }
  return null;
}

function touchCache(db: Database, entry: CacheRow): CacheRow {
  db.query("UPDATE actions_caches SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(entry.id);
  return entry;
}

export function listCaches(db: Database, repoId: number, limit = 30, offset = 0): CacheRow[] {
  return db
    .query<CacheRow, [number, number, number]>("SELECT * FROM actions_caches WHERE repo_id = ? AND finalized = 1 ORDER BY last_used_at DESC LIMIT ? OFFSET ?")
    .all(repoId, limit, offset);
}

export async function deleteCache(db: Database, entry: CacheRow): Promise<void> {
  await deleteBlob(db, entry, "caches");
}

async function deleteBlob(db: Database, row: ArtifactRow | CacheRow, kind: "artifacts" | "caches",
  eligible: (current: ArtifactRow | CacheRow) => boolean = () => true): Promise<boolean> {
  return withUploadLock(row.path, async () => {
    const current = kind === "artifacts" ? getArtifact(db, row.id) : getCache(db, row.id);
    if (!current || !eligible(current)) return false;
    if (current.path !== row.path) return deleteBlob(db, current, kind, eligible);
    await withStorageBudget(db, storageDataDir(db), current.repo_id, current.path, async () => {
      db.query(`DELETE FROM actions_${kind} WHERE id = ?`).run(current.id);
      if (kind === "caches") db.query("DELETE FROM settings WHERE key = ?").run(`actions_cache_owner:${current.id}`);
      await Promise.all([rm(current.path, { force: true }), rm(`${current.path}.blocks`, { recursive: true, force: true })]);
    });
    return true;
  });
}

const ORPHAN_GRACE_MS = 86_400_000;
const orphanScans = new WeakMap<Database, AsyncGenerator<StoredFile>>();

async function closeOrphanScan(db: Database): Promise<void> {
  const scan = orphanScans.get(db);
  orphanScans.delete(db);
  await scan?.return(undefined);
}

async function reconcileOrphans(db: Database, dataDir: string, now: Date, bounded: boolean): Promise<number> {
  await prepareStorageQuota(db, dataDir);
  let scan = bounded ? orphanScans.get(db) : undefined;
  if (!scan) {
    scan = storedFiles(dataDir);
    if (bounded) orphanScans.set(db, scan);
  }
  let removed = 0;
  try {
    for (let visited = 0; !bounded || visited < 10_000; visited++) {
      if (visited > 0 && visited % 256 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const next = await scan.next();
      if (next.done) { if (bounded) orphanScans.delete(db); break; }
      const file = next.value;
      if (!file.basePath || now.getTime() - file.mtimeMs < ORPHAN_GRACE_MS || uploadInProgress(file.basePath)) continue;
      await withUploadLock(file.basePath, async () => {
        if (!await safeBlobPath(dataDir, file.basePath!, file.repoId)) return;
        if (!file.temporary && db.query("SELECT 1 FROM actions_artifacts WHERE path = ? UNION ALL SELECT 1 FROM actions_caches WHERE path = ? LIMIT 1").get(file.basePath, file.basePath)) return;
        const current = await lstat(file.path).catch(() => null);
        if (!current?.isFile() || current.isSymbolicLink() || now.getTime() - current.mtimeMs < ORPHAN_GRACE_MS) return;
        await rm(file.path);
        await releaseOrphanBytes(dataDir, { ...file, size: current.size });
        if (dirname(file.path).endsWith(".blocks")) await rmdir(dirname(file.path)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error;
        });
        removed++;
      });
    }
    return removed;
  } catch (error) {
    if (bounded) await closeOrphanScan(db);
    throw error;
  } finally {
    if (!bounded) await scan.return(undefined);
  }
}

/** Drops expired artifacts, caches nobody has read for a week, and uploads that were never finished. */
export async function sweepStorage(db: Database, now = new Date(), dataDir?: string, bounded = false): Promise<{ artifacts: number; caches: number; orphans: number }> {
  const directory = storageDataDir(db, dataDir);
  const stale = new Date(now.getTime() - CACHE_IDLE_DAYS * 86_400_000).toISOString();
  const abandoned = new Date(now.getTime() - 86_400_000).toISOString();
  const artifacts = db
    .query<ArtifactRow, [string, string]>("SELECT * FROM actions_artifacts WHERE expires_at <= ? OR (finalized = 0 AND created_at <= ?)")
    .all(now.toISOString(), abandoned);
  let removedArtifacts = 0, removedCaches = 0;
  for (const artifact of artifacts) if (!uploadInProgress(artifact.path) && await deleteBlob(db, artifact, "artifacts", (current) =>
    (current as ArtifactRow).expires_at <= now.toISOString() || !current.finalized && current.created_at <= abandoned)) removedArtifacts++;
  const caches = db
    .query<CacheRow, [string, string]>("SELECT * FROM actions_caches WHERE last_used_at <= ? OR (finalized = 0 AND created_at <= ?)")
    .all(stale, abandoned);
  for (const entry of caches) if (!uploadInProgress(entry.path) && await deleteBlob(db, entry, "caches", (current) =>
    (current as CacheRow).last_used_at <= stale || !current.finalized && current.created_at <= abandoned)) removedCaches++;
  const orphans = await reconcileOrphans(db, directory, now, bounded);
  return { artifacts: removedArtifacts, caches: removedCaches, orphans };
}

/** Runs storage retention and one reconciliation batch every six hours. */
export class StorageSweeper {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;

  constructor(
    private db: Database,
    private intervalMs = 6 * 3_600_000,
    private dataDir?: string,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.pending) return;
      const pending = sweepStorage(this.db, new Date(), this.dataDir, true)
        .then(() => {}, (err) => { console.error("actions storage sweep failed:", err); });
      this.pending = pending;
      void pending.finally(() => { if (this.pending === pending) this.pending = undefined; });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.pending;
    await closeOrphanScan(this.db);
  }
}
