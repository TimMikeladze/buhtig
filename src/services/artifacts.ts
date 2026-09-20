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
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { secretKey } from "./secrets.ts";

export const DEFAULT_RETENTION_DAYS = 90;
export const CACHE_IDLE_DAYS = 7;
/** A single artifact or cache entry is capped, so one workflow cannot fill the disk by itself. */
export const MAX_BLOB_BYTES = 10 * 1024 * 1024 * 1024;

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
  const days = Math.min(Math.max(input.retentionDays ?? DEFAULT_RETENTION_DAYS, 1), 400);
  const expires = new Date(Date.now() + days * 86_400_000).toISOString();
  const id = crypto.randomUUID();
  const path = blobPath(dataDir, input.repoId, "artifacts", id);
  await mkdir(join(path, ".."), { recursive: true });
  // Re-uploading a name replaces it: a re-run should not fail on its own previous attempt.
  db.query("DELETE FROM actions_artifacts WHERE run_id = ? AND name = ?").run(input.runId, input.name);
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
  db.query("DELETE FROM actions_artifacts WHERE id = ?").run(artifact.id);
  await rm(artifact.path, { force: true }).catch(() => undefined);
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
  input: { repoId: number; scope: string; key: string; version: string },
): Promise<CacheRow> {
  const existing = db
    .query<CacheRow, [number, string, string, string]>("SELECT * FROM actions_caches WHERE repo_id = ? AND scope = ? AND key = ? AND version = ?")
    .get(input.repoId, input.scope, input.key, input.version);
  // An entry that already exists is immutable, as on GitHub: the upload is refused, not replaced.
  if (existing?.finalized) return existing;
  if (existing) await rm(existing.path, { force: true }).catch(() => undefined);

  const id = crypto.randomUUID();
  const path = blobPath(dataDir, input.repoId, "caches", id);
  await mkdir(join(path, ".."), { recursive: true });
  if (existing) {
    return db.query<CacheRow, [string, number]>("UPDATE actions_caches SET path = ?, size = 0 WHERE id = ? RETURNING *").get(path, existing.id) as CacheRow;
  }
  return db
    .query<CacheRow, [number, string, string, string, string]>(
      "INSERT INTO actions_caches (repo_id, scope, key, version, path) VALUES (?, ?, ?, ?, ?) RETURNING *",
    )
    .get(input.repoId, input.scope, input.key, input.version, path) as CacheRow;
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
  db.query("DELETE FROM actions_caches WHERE id = ?").run(entry.id);
  await rm(entry.path, { force: true }).catch(() => undefined);
}

/** Drops expired artifacts, caches nobody has read for a week, and uploads that were never finished. */
export async function sweepStorage(db: Database, now = new Date()): Promise<{ artifacts: number; caches: number }> {
  const stale = new Date(now.getTime() - CACHE_IDLE_DAYS * 86_400_000).toISOString();
  const abandoned = new Date(now.getTime() - 86_400_000).toISOString();
  const artifacts = db
    .query<ArtifactRow, [string, string]>("SELECT * FROM actions_artifacts WHERE expires_at <= ? OR (finalized = 0 AND created_at <= ?)")
    .all(now.toISOString(), abandoned);
  for (const artifact of artifacts) await deleteArtifact(db, artifact);
  const caches = db
    .query<CacheRow, [string, string]>("SELECT * FROM actions_caches WHERE last_used_at <= ? OR (finalized = 0 AND created_at <= ?)")
    .all(stale, abandoned);
  for (const entry of caches) await deleteCache(db, entry);
  return { artifacts: artifacts.length, caches: caches.length };
}

/** Runs `sweepStorage` daily. Started with the server. */
export class StorageSweeper {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private db: Database,
    private intervalMs = 6 * 3_600_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void sweepStorage(this.db).catch((err) => console.error("actions storage sweep failed:", err)), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
