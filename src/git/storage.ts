import type { Database } from "bun:sqlite";
import { lstat, mkdir, realpath, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { repoPath } from "./exec.ts";
import { withDataLock } from "../db/lock.ts";

export function repoStoragePath(dataDir: string, id: number): string {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("invalid repository storage ID");
  // The leading dot cannot collide with a legacy owner name.
  return join(dataDir, "repos", ".by-id", `${id}.git`);
}

export function markRepoStorageReady(db: Database, id: number): void {
  db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, 'ready')").run(`repo_storage:${id}`);
}

async function directory(path: string): Promise<boolean> {
  const info = await lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (!info) return false;
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`repository storage must be a directory, not a symlink: ${path}`);
  return true;
}

async function storageRoot(dataDir: string): Promise<void> {
  for (const path of [join(dataDir, "repos"), join(dataDir, "repos", ".by-id"), join(dataDir, "repos", ".by-id", ".staging")]) {
    if (!(await directory(path))) await mkdir(path, { recursive: true });
  }
}

const STAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function stagingPath(dataDir: string, stage: string): string {
  if (!STAGE_ID.test(stage)) throw new Error("invalid repository publication stage");
  return join(dataDir, "repos", ".by-id", ".staging", `${stage}.git`);
}

/** Prepare Git data before committing any database row that startup must recover. */
export async function allocateRepoStaging(dataDir: string): Promise<{ stage: string; path: string }> {
  await storageRoot(dataDir);
  const stage = crypto.randomUUID();
  const path = stagingPath(dataDir, stage);
  await mkdir(path);
  return { stage, path };
}

/** Called in the same SQLite transaction that inserts the repository row. */
export function recordRepoPublication(db: Database, id: number, stage: string): void {
  if (!STAGE_ID.test(stage)) throw new Error("invalid repository publication stage");
  db.query("INSERT INTO settings (key, value) VALUES (?, ?)").run(`repo_storage:${id}`, JSON.stringify({ stage }));
}

function publicationStage(saved: string | undefined): string | null {
  if (!saved || saved === "ready") return null;
  let value: unknown;
  try { value = JSON.parse(saved); } catch { return null; }
  if (!value || typeof value !== "object" || !("stage" in value)) return null;
  if (typeof value.stage !== "string" || !STAGE_ID.test(value.stage) || saved !== JSON.stringify({ stage: value.stage })) {
    throw new Error("invalid repository publication journal");
  }
  return value.stage;
}

interface StoragePlan { id: number; source: string; target: string; moved: boolean; journal: string }

async function publicationPlan(dataDir: string, id: number, stage: string): Promise<StoragePlan> {
  const source = stagingPath(dataDir, stage);
  const target = repoStoragePath(dataDir, id);
  const hasSource = await directory(source);
  const hasTarget = await directory(target);
  if (hasSource && hasTarget) throw new Error(`repository ${id}: both staged and immutable storage exist; neither was overwritten`);
  if (!hasSource && !hasTarget) throw new Error(`repository ${id}: journaled repository storage is missing`);
  return { id, source, target, moved: !hasSource, journal: JSON.stringify({ stage }) };
}

/** Once a row exists, retain the journal on failure so startup can finish publication. */
export async function publishRepoStorage(db: Database, dataDir: string, id: number): Promise<void> {
  return withDataLock(dataDir, "storage", () => publishRepoStorageLocked(db, dataDir, id), { timeoutMs: 120_000 });
}

async function publishRepoStorageLocked(db: Database, dataDir: string, id: number): Promise<void> {
  await storageRoot(dataDir);
  const saved = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(`repo_storage:${id}`)?.value;
  if (saved === "ready") {
    if (!(await directory(repoStoragePath(dataDir, id)))) throw new Error(`repository ${id}: immutable storage is missing`);
    return;
  }
  const stage = publicationStage(saved);
  if (!stage) throw new Error(`repository ${id}: publication journal is missing`);
  const plan = await publicationPlan(dataDir, id, stage);
  if (!plan.moved) await rename(plan.source, plan.target);
  markRepoStorageReady(db, id);
}

interface LegacyRepo { id: number; name: string; username: string | null; displayUsername: string | null; slug: string | null }

/** Journal each rename before touching the filesystem so an interrupted upgrade can resume. */
export async function migrateRepoStorage(db: Database, dataDir: string): Promise<void> {
  return withDataLock(dataDir, "storage", () => migrateRepoStorageLocked(db, dataDir), { timeoutMs: 120_000 });
}

async function migrateRepoStorageLocked(db: Database, dataDir: string): Promise<void> {
  await storageRoot(dataDir);
  const repos = db.query<LegacyRepo, []>(`SELECT r.id, r.name, u.username, u.displayUsername, o.slug
    FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id ORDER BY r.id`).all();
  const plans: StoragePlan[] = [];
  const sources = new Set<string>();
  for (const repo of repos) {
    const key = `repo_storage:${repo.id}`;
    const saved = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key)?.value;
    const target = repoStoragePath(dataDir, repo.id);
    if (saved === "ready") {
      if (!(await directory(target))) throw new Error(`repository ${repo.id} is missing from ${target}`);
      continue;
    }
    const stage = publicationStage(saved);
    if (stage) {
      const plan = await publicationPlan(dataDir, repo.id, stage);
      if (!plan.moved) {
        const canonical = await realpath(plan.source);
        if (sources.has(canonical)) throw new Error(`repository ${repo.id}: multiple identities claim the same staged directory`);
        sources.add(canonical);
      }
      plans.push(plan);
      continue;
    }
    const owner = repo.username ?? repo.slug;
    if (!owner || (repo.username && repo.displayUsername && repo.username.toLowerCase() !== repo.displayUsername.toLowerCase())) {
      throw new Error(`repository ${repo.id}: legacy owner identity is ambiguous; repair the identity before upgrading`);
    }
    if (db.query("SELECT 1 FROM user u JOIN organization o ON lower(u.username) = lower(o.slug) WHERE lower(u.username) = lower(?)").get(owner)) {
      throw new Error(`repository ${repo.id}: legacy user and organization namespaces collide`);
    }
    const source = repoPath(dataDir, repo.displayUsername ?? owner, repo.name);
    if (saved && saved !== JSON.stringify({ source: resolve(source) })) throw new Error(`repository ${repo.id}: invalid storage migration journal`);
    await directory(dirname(source));
    const hasSource = await directory(source);
    const hasTarget = await directory(target);
    if (hasSource && hasTarget) throw new Error(`repository ${repo.id}: both legacy and immutable storage exist; neither was overwritten`);
    if (!hasSource && !(hasTarget && saved)) throw new Error(`repository ${repo.id}: legacy storage is missing or immutable storage is unclaimed`);
    if (hasSource) {
      const canonical = await realpath(source);
      if (sources.has(canonical)) throw new Error(`repository ${repo.id}: multiple identities claim the same legacy directory`);
      sources.add(canonical);
    }
    plans.push({ id: repo.id, source, target, moved: !hasSource, journal: JSON.stringify({ source: resolve(source) }) });
  }
  // Validate every candidate before moving any of them.
  for (const plan of plans) {
    db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(`repo_storage:${plan.id}`, plan.journal);
    if (!plan.moved) await rename(plan.source, plan.target);
    markRepoStorageReady(db, plan.id);
  }
}
