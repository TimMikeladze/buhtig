/**
 * The artifact and cache protocols, as the official actions speak them.
 *
 * None of these shapes are ours to choose: `actions/upload-artifact@v4` and
 * `actions/download-artifact@v4` talk twirp to an `ArtifactService` and then move the zip through a
 * "signed" Azure blob URL; `actions/cache@v4` talks twirp to a `CacheService`, and `@v3` still
 * talks the older `_apis/artifactcache` REST. Implementing all three is what makes the common
 * workflows portable rather than nearly portable.
 *
 * Everything here is authenticated by the job token the server handed the runner, and every request
 * is pinned to that job's run — a token cannot read another run's artifacts.
 *
 * The blob URLs are HMAC-signed over what they grant, so they need no session and cannot be edited
 * into a URL for a different blob.
 */
import { Hono } from "hono";
import { readdir, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { boundedText, combineFiles, streamToFile, withUploadLock, writeFileRange } from "./upload.ts";
import { join } from "node:path";
import { publicUrlOf } from "../config.ts";
import { withStorageBudget } from "../services/storage-quota.ts";
import {
  BLOB_URL_TTL_MS,
  blobByteLimit,
  cacheReservation,
  cacheScope,
  cacheScopes,
  createArtifact,
  deleteArtifact,
  finalizeArtifact,
  finalizeCache,
  getArtifact,
  getArtifactByName,
  getCache,
  listArtifacts,
  lookupCache,
  reserveCache,
  signBlobUrl,
  verifyBlobUrl,
  type ArtifactRow,
  type CacheRow,
} from "../services/artifacts.ts";
import { jobByToken, jobTokenActive } from "../services/runners.ts";
import { getJob, getRun, type JobRow, type RunRow } from "../services/runs.ts";
import { getRepoById, type Repo } from "../services/repos.ts";
import type { AppEnv } from "../server.ts";
import { ctxOf } from "./access.ts";
import { ApiError, unauthorized } from "./errors.ts";

export const actionsResultsRouter = new Hono<AppEnv>();
export const actionsCacheRouter = new Hono<AppEnv>();

type C = Parameters<typeof ctxOf>[0];

interface JobScope {
  job: JobRow;
  run: RunRow;
  repo: Repo;
}

/** Reads and writes both require the current job attempt's live credential. */
function requireJob(c: C): JobScope {
  const header = c.req.header("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const { db } = ctxOf(c);
  const job = token ? jobByToken(db, token) : null;
  const run = job ? getRun(db, job.run_id) : null;
  const repo = run ? getRepoById(db, run.repo_id) : null;
  if (!job || !run || !repo) throw unauthorized("Invalid job token");
  return { job, run, repo };
}

async function protocolBody(c: C): Promise<Record<string, unknown>> {
  try {
    const text = await c.req.text();
    if (!text.trim()) return {};
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "invalid_json", "Request body must be a JSON object");
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ApiError || error instanceof HTTPException) throw error;
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON");
  }
}

/** A run id as the protocols carry it: a string, and sometimes namespaced. */
function runIdOf(value: unknown, fallback: number): number {
  const text = String(value ?? "");
  const digits = /(\d+)\s*$/.exec(text);
  return digits ? Number(digits[1]) : fallback;
}

function reservation(scope: JobScope): string { return `${scope.job.id}:${scope.job.token_hash}`; }

function assertCacheWrite(c: C, entry: CacheRow, scope: JobScope): void {
  if (entry.repo_id !== scope.repo.id || entry.scope !== scope.run.ref || cacheReservation(ctxOf(c).db, entry.id) !== reservation(scope)) {
    throw new ApiError(403, "forbidden", "This cache reservation does not belong to this job");
  }
  if (entry.finalized) throw new ApiError(409, "conflict", "This cache entry is finalized");
}

function blobUrl(c: C, kind: "artifacts" | "caches", id: number, action: "upload" | "download"): string {
  const ctx = ctxOf(c);
  const row = kind === "artifacts" ? getArtifact(ctx.db, id)! : getCache(ctx.db, id)!;
  const job = requireJob(c).job;
  const expires = Date.now() + BLOB_URL_TTL_MS;
  const jobId = job.id;
  const subject = `${action}:${kind}:${id}:${expires}:${jobId}:${job.token_hash}:${row.path}`;
  return `${publicUrlOf(ctx)}/api/v1/actions-results/blobs/${kind}/${id}?action=${action}&expires=${expires}&job=${jobId}&sig=${signBlobUrl(ctx.db, subject)}`;
}

/* ------------------------------------------------------------------ twirp */

const ARTIFACT_SERVICE = "github.actions.results.api.v1.ArtifactService";
const CACHE_SERVICE = "github.actions.results.api.v1.CacheService";

actionsResultsRouter.post(`/twirp/${ARTIFACT_SERVICE}/:method`, async (c) => {
  const method = c.req.param("method");
  requireJob(c);
  const body = await protocolBody(c);
  const ctx = ctxOf(c);

  if (method === "CreateArtifact") {
    const scope = requireJob(c);
    const artifact = await createArtifact(ctx.db, ctx.dataDir, {
      runId: scope.run.id,
      repoId: scope.repo.id,
      name: String(body.name ?? "artifact"),
      retentionDays: expiryDays(body.expires_at),
    });
    return c.json({ ok: true, signed_upload_url: blobUrl(c, "artifacts", artifact.id, "upload") });
  }

  if (method === "FinalizeArtifact") {
    const scope = requireJob(c);
    const artifact = getArtifactByName(ctx.db, scope.run.id, String(body.name ?? ""));
    if (!artifact) throw new ApiError(404, "not_found", "Artifact not found");
    const finalized = await withUploadLock(artifact.path, async () => {
      requireJob(c);
      const current = getArtifact(ctx.db, artifact.id);
      if (!current) throw new ApiError(404, "not_found", "Artifact not found");
      return finalizeArtifact(ctx.db, current, hashOf(body.hash));
    });
    return c.json({ ok: true, artifact_id: String(finalized.id) });
  }

  if (method === "ListArtifacts") {
    const scope = requireJob(c);
    const runId = runIdOf(body.workflow_run_backend_id, scope.run.id);
    if (runId !== scope.run.id) throw new ApiError(403, "forbidden", "That run is not this job's run");
    const filter = body.name_filter === undefined || body.name_filter === null ? undefined : String((body.name_filter as { value?: string }).value ?? body.name_filter);
    return c.json({ artifacts: listArtifacts(ctx.db, runId, filter).map((artifact) => artifactJson(scope, artifact)) });
  }

  if (method === "GetSignedArtifactURL") {
    const scope = requireJob(c);
    const artifact = getArtifactByName(ctx.db, scope.run.id, String(body.name ?? ""));
    if (!artifact) throw new ApiError(404, "not_found", "Artifact not found");
    return c.json({ signed_url: blobUrl(c, "artifacts", artifact.id, "download") });
  }

  if (method === "DeleteArtifact") {
    const scope = requireJob(c);
    const artifact = getArtifactByName(ctx.db, scope.run.id, String(body.name ?? ""));
    if (!artifact) throw new ApiError(404, "not_found", "Artifact not found");
    await deleteArtifact(ctx.db, artifact);
    return c.json({ ok: true, artifact_id: String(artifact.id) });
  }

  throw new ApiError(404, "not_found", `Unknown ArtifactService method ${method}`);
});

actionsResultsRouter.post(`/twirp/${CACHE_SERVICE}/:method`, async (c) => {
  const method = c.req.param("method");
  requireJob(c);
  const body = await protocolBody(c);
  const ctx = ctxOf(c);

  if (method === "CreateCacheEntry") {
    const scope = requireJob(c);
    const entry = await reserveCache(ctx.db, ctx.dataDir, {
      repoId: scope.repo.id,
      scope: cacheScope(scope.run.ref),
      key: String(body.key ?? ""),
      version: String(body.version ?? ""),
      reservation: reservation(scope),
    });
    // An entry that already exists is not replaced: the action skips the upload, as it does on GitHub.
    if (entry.finalized) return c.json({ ok: false, signed_upload_url: "" });
    return c.json({ ok: true, signed_upload_url: blobUrl(c, "caches", entry.id, "upload") });
  }

  if (method === "FinalizeCacheEntryUpload" || method === "FinalizeCacheEntry") {
    const scope = requireJob(c);
    const entry = ctx.db
      .query<CacheRow, [number, string, string, string]>("SELECT * FROM actions_caches WHERE repo_id = ? AND scope = ? AND key = ? AND version = ?")
      .get(scope.repo.id, cacheScope(scope.run.ref), String(body.key ?? ""), String(body.version ?? ""));
    if (!entry) throw new ApiError(404, "not_found", "Cache entry not found");
    const done = await withUploadLock(entry.path, async () => {
      const current = getCache(ctx.db, entry.id);
      if (!current) throw new ApiError(404, "not_found", "Cache entry not found");
      assertCacheWrite(c, current, requireJob(c));
      return finalizeCache(ctx.db, current);
    });
    return c.json({ ok: true, entry_id: String(done.id) });
  }

  if (method === "GetCacheEntryDownloadURL") {
    const scope = requireJob(c);
    const keys = [String(body.key ?? ""), ...((body.restore_keys as string[] | undefined) ?? [])].filter(Boolean);
    const entry = lookupCache(ctx.db, scope.repo.id, cacheScopes(scope.run.ref, scope.repo.default_branch), String(body.version ?? ""), keys);
    if (!entry) return c.json({ ok: false, signed_download_url: "", matched_key: "" });
    return c.json({ ok: true, signed_download_url: blobUrl(c, "caches", entry.id, "download"), matched_key: entry.key });
  }

  throw new ApiError(404, "not_found", `Unknown CacheService method ${method}`);
});

function artifactJson(scope: JobScope, artifact: ArtifactRow) {
  return {
    workflow_run_backend_id: String(scope.run.id),
    workflow_job_run_backend_id: String(scope.job.id),
    database_id: String(artifact.id),
    name: artifact.name,
    size: String(artifact.size),
    created_at: artifact.created_at,
  };
}

function expiryDays(value: unknown): number | undefined {
  const raw = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(raw)) return undefined;
  return Math.max(1, Math.round((raw - Date.now()) / 86_400_000));
}

function hashOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const wrapped = (value as { value?: string } | undefined)?.value;
  return typeof wrapped === "string" ? wrapped : undefined;
}

/* ------------------------------------------------------------------ blobs */

/** The signed URL both halves of a transfer use. The signature says which blob, and which direction. */
function signedBlob(c: C): { kind: "artifacts" | "caches"; row: ArtifactRow | CacheRow } {
  const kind = c.req.param("kind");
  const id = Number(c.req.param("id"));
  const action = c.req.query("action");
  const expires = Number(c.req.query("expires"));
  const jobId = Number(c.req.query("job"));
  const { db } = ctxOf(c);
  const invalid = () => new ApiError(403, "forbidden", "This upload or download URL is not valid");
  if ((kind !== "caches" && kind !== "artifacts") || !Number.isSafeInteger(id) || !Number.isSafeInteger(expires) || expires <= Date.now() || !Number.isSafeInteger(jobId) || action !== (c.req.method === "PUT" ? "upload" : "download")) throw invalid();
  const row = kind === "artifacts" ? getArtifact(db, id) : getCache(db, id);
  const job = getJob(db, jobId);
  if (!row || !job || !jobTokenActive(job)) throw invalid();
  const run = getRun(db, job.run_id);
  if (!run || row.repo_id !== run.repo_id || (kind === "artifacts" && (row as ArtifactRow).run_id !== run.id)) throw invalid();
  const subject = `${action}:${kind}:${id}:${expires}:${jobId}:${job.token_hash}:${row.path}`;
  if (!verifyBlobUrl(db, subject, c.req.query("sig") ?? "")) throw invalid();
  if (action === "upload") {
    if (kind === "caches" && ((row as CacheRow).scope !== cacheScope(run.ref) || cacheReservation(db, id) !== `${job.id}:${job.token_hash}`)) throw invalid();
    if (row.finalized) throw new ApiError(409, "conflict", "This blob is finalized");
  } else if (!row.finalized) throw new ApiError(404, "not_found", "Blob is not finalized");
  return { kind, row };
}

function blockName(id: string): string {
  if (!id || id.length > 1024) throw new ApiError(400, "invalid", "Invalid block ID");
  return createHash("sha256").update(id).digest("hex");
}

function blockListIds(xml: string): string[] {
  return [...xml.matchAll(/<(?:Latest|Committed|Uncommitted)>([^<]*)<\/(?:Latest|Committed|Uncommitted)>/g)].map((m) => m[1] ?? "");
}

async function blocksSize(path: string, except?: string): Promise<number> {
  const names = await readdir(path).catch(() => [] as string[]);
  if (names.length >= 50_000 && (!except || !names.includes(except))) throw new HTTPException(413, { message: "Too many upload blocks" });
  let size = 0;
  for (const name of names) if (name !== except) size += (await stat(join(path, name))).size;
  return size;
}

actionsResultsRouter.put("/blobs/:kind/:id", async (c) => {
  const initial = signedBlob(c);
  return withUploadLock(initial.row.path, async () => {
    const { row } = signedBlob(c);
    const ctx = ctxOf(c);
    return withStorageBudget(ctx.db, ctx.dataDir, row.repo_id, row.path, async (budget) => {
      const comp = c.req.query("comp");
      const limit = blobByteLimit();
      const blocks = `${row.path}.blocks`;
      if (comp === "block") {
        const name = blockName(c.req.query("blockid") ?? "");
        const remaining = limit - await blocksSize(blocks, name);
        await streamToFile(c.req.raw.body, join(blocks, name), remaining, undefined, budget);
      } else if (comp === "blocklist") {
        const ids = blockListIds(await boundedText(c.req.raw.body, 1024 * 1024));
        if (ids.length > 50_000) throw new HTTPException(413, { message: "Too many upload blocks" });
        const paths = ids.map((id) => join(blocks, blockName(id)));
        let size = 0;
        for (const path of paths) {
          const part = await stat(path).catch(() => { throw new ApiError(400, "invalid", "Upload block not found"); });
          size += part.size;
          if (size > limit) throw new HTTPException(413, { message: "Upload exceeds the byte limit" });
        }
        await combineFiles(paths, row.path, limit, budget);
        await rm(blocks, { recursive: true, force: true });
      } else if (!comp) await streamToFile(c.req.raw.body, row.path, limit, undefined, budget);
      else throw new ApiError(400, "invalid", "Unknown blob operation");
      return c.body(null, 201);
    }, () => { signedBlob(c); });
  });
});

actionsResultsRouter.get("/blobs/:kind/:id", async (c) => {
  const { row } = signedBlob(c);
  const file = Bun.file(row.path);
  if (!(await file.exists())) throw new ApiError(404, "not_found", "Blob not found");
  return new Response(file, { headers: { "content-type": "application/zip" } });
});

/* -------------------------------------------------------- cache, v1 (REST) */

/** `actions/cache@v3` asks here first; a miss is a 204, which is what makes a cold cache silent. */
actionsCacheRouter.get("/_apis/artifactcache/cache", (c) => {
  const scope = requireJob(c);
  const { db } = ctxOf(c);
  const keys = (c.req.query("keys") ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const entry = lookupCache(db, scope.repo.id, cacheScopes(scope.run.ref, scope.repo.default_branch), c.req.query("version") ?? "", keys);
  if (!entry) return c.body(null, 204);
  return c.json({ cacheKey: entry.key, scope: entry.scope, archiveLocation: blobUrl(c, "caches", entry.id, "download") });
});

actionsCacheRouter.post("/_apis/artifactcache/caches", async (c) => {
  const scope = requireJob(c);
  const ctx = ctxOf(c);
  const body = await protocolBody(c);
  const entry = await reserveCache(ctx.db, ctx.dataDir, {
    repoId: scope.repo.id,
    scope: cacheScope(scope.run.ref),
    key: String(body.key ?? ""),
    version: String(body.version ?? ""),
    reservation: reservation(scope),
  });
  if (entry.finalized) throw new ApiError(409, "conflict", "A cache entry with that key and version already exists");
  return c.json({ cacheId: entry.id });
});

/** v3 uploads in ranges, so the bytes are written where the `Content-Range` says they belong. */
actionsCacheRouter.patch("/_apis/artifactcache/caches/:id", async (c) => {
  const scope = requireJob(c);
  const entry = getCache(ctxOf(c).db, Number(c.req.param("id")));
  if (!entry) throw new ApiError(404, "not_found", "Cache entry not found");
  assertCacheWrite(c, entry, scope);
  return withUploadLock(entry.path, async () => {
    const current = getCache(ctxOf(c).db, entry.id);
    if (!current) throw new ApiError(404, "not_found", "Cache entry not found");
    assertCacheWrite(c, current, requireJob(c));
    const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(c.req.header("content-range") ?? "");
    if (!range) throw new ApiError(400, "invalid", "A valid Content-Range is required");
    const offset = Number(range[1]), end = Number(range[2]);
    const total = range[3] === "*" ? end + 1 : Number(range[3]);
    if (![offset, end, total].every(Number.isSafeInteger) || offset < 0 || end < offset || total <= end) throw new ApiError(400, "invalid", "Invalid Content-Range");
    if (end >= blobByteLimit() || total > blobByteLimit()) throw new HTTPException(413, { message: "Upload exceeds the byte limit" });
    const ctx = ctxOf(c);
    await withStorageBudget(ctx.db, ctx.dataDir, entry.repo_id, entry.path, async (budget) => {
      await writeFileRange(c.req.raw.body, entry.path, offset, end - offset + 1, blobByteLimit(), budget);
    }, () => {
      const current = getCache(ctx.db, entry.id);
      if (!current) throw new ApiError(404, "not_found", "Cache entry not found");
      assertCacheWrite(c, current, requireJob(c));
    });
    return c.body(null, 204);
  });
});

actionsCacheRouter.post("/_apis/artifactcache/caches/:id", async (c) => {
  const scope = requireJob(c);
  const { db } = ctxOf(c);
  const entry = getCache(db, Number(c.req.param("id")));
  if (!entry) throw new ApiError(404, "not_found", "Cache entry not found");
  assertCacheWrite(c, entry, scope);
  await withUploadLock(entry.path, async () => {
    const current = getCache(db, entry.id);
    if (!current) throw new ApiError(404, "not_found", "Cache entry not found");
    assertCacheWrite(c, current, requireJob(c));
    await finalizeCache(db, current);
  });
  return c.body(null, 204);
});
