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
import { open as openFile } from "node:fs/promises";
import { join } from "node:path";
import {
  cacheScope,
  cacheScopes,
  createArtifact,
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
import { jobByToken } from "../services/runners.ts";
import { getRun, type JobRow, type RunRow } from "../services/runs.ts";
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

/** The job behind `ACTIONS_RUNTIME_TOKEN`. Writes need a job that is still running. */
function requireJob(c: C, forWrite = true): JobScope {
  const header = c.req.header("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const { db } = ctxOf(c);
  const job = token ? jobByToken(db, token) : null;
  const run = job ? getRun(db, job.run_id) : null;
  const repo = run ? getRepoById(db, run.repo_id) : null;
  if (!job || !run || !repo) throw unauthorized("Invalid job token");
  if (forWrite && job.status !== "in_progress") throw new ApiError(403, "forbidden", "This job is no longer running");
  return { job, run, repo };
}

/** A run id as the protocols carry it: a string, and sometimes namespaced. */
function runIdOf(value: unknown, fallback: number): number {
  const text = String(value ?? "");
  const digits = /(\d+)\s*$/.exec(text);
  return digits ? Number(digits[1]) : fallback;
}

function blobUrl(c: C, kind: "artifacts" | "caches", id: number, action: "upload" | "download"): string {
  const ctx = ctxOf(c);
  const subject = `${action}:${kind}:${id}`;
  return `${ctx.url}/api/v1/actions-results/blobs/${kind}/${id}?action=${action}&sig=${signBlobUrl(ctx.db, subject)}`;
}

/* ------------------------------------------------------------------ twirp */

const ARTIFACT_SERVICE = "github.actions.results.api.v1.ArtifactService";
const CACHE_SERVICE = "github.actions.results.api.v1.CacheService";

actionsResultsRouter.post(`/twirp/${ARTIFACT_SERVICE}/:method`, async (c) => {
  const method = c.req.param("method");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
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
    const finalized = await finalizeArtifact(ctx.db, artifact, hashOf(body.hash));
    return c.json({ ok: true, artifact_id: String(finalized.id) });
  }

  if (method === "ListArtifacts") {
    const scope = requireJob(c, false);
    const runId = runIdOf(body.workflow_run_backend_id, scope.run.id);
    if (runId !== scope.run.id) throw new ApiError(403, "forbidden", "That run is not this job's run");
    const filter = body.name_filter === undefined || body.name_filter === null ? undefined : String((body.name_filter as { value?: string }).value ?? body.name_filter);
    return c.json({ artifacts: listArtifacts(ctx.db, runId, filter).map((artifact) => artifactJson(scope, artifact)) });
  }

  if (method === "GetSignedArtifactURL") {
    const scope = requireJob(c, false);
    const artifact = getArtifactByName(ctx.db, scope.run.id, String(body.name ?? ""));
    if (!artifact) throw new ApiError(404, "not_found", "Artifact not found");
    return c.json({ signed_url: blobUrl(c, "artifacts", artifact.id, "download") });
  }

  if (method === "DeleteArtifact") {
    const scope = requireJob(c);
    const artifact = getArtifactByName(ctx.db, scope.run.id, String(body.name ?? ""));
    if (!artifact) throw new ApiError(404, "not_found", "Artifact not found");
    ctx.db.query("DELETE FROM actions_artifacts WHERE id = ?").run(artifact.id);
    return c.json({ ok: true, artifact_id: String(artifact.id) });
  }

  throw new ApiError(404, "not_found", `Unknown ArtifactService method ${method}`);
});

actionsResultsRouter.post(`/twirp/${CACHE_SERVICE}/:method`, async (c) => {
  const method = c.req.param("method");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const ctx = ctxOf(c);

  if (method === "CreateCacheEntry") {
    const scope = requireJob(c);
    const entry = await reserveCache(ctx.db, ctx.dataDir, {
      repoId: scope.repo.id,
      scope: cacheScope(scope.run.ref),
      key: String(body.key ?? ""),
      version: String(body.version ?? ""),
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
    const done = await finalizeCache(ctx.db, entry);
    return c.json({ ok: true, entry_id: String(done.id) });
  }

  if (method === "GetCacheEntryDownloadURL") {
    const scope = requireJob(c, false);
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
  const kind = c.req.param("kind") === "caches" ? ("caches" as const) : ("artifacts" as const);
  const id = Number(c.req.param("id"));
  const action = c.req.query("action") === "upload" ? "upload" : "download";
  const signature = c.req.query("sig") ?? "";
  const { db } = ctxOf(c);
  if (!Number.isSafeInteger(id) || !verifyBlobUrl(db, `${action}:${kind}:${id}`, signature)) {
    throw new ApiError(403, "forbidden", "This upload or download URL is not valid");
  }
  const row = kind === "artifacts" ? getArtifact(db, id) : getCache(db, id);
  if (!row) throw new ApiError(404, "not_found", "Blob not found");
  return { kind, row };
}

/** Azure block ids are base64; they name files, so they are reduced to something a path can hold. */
function blockName(id: string): string {
  return Buffer.from(id, "utf8").toString("hex").slice(0, 120);
}

function blockListIds(xml: string): string[] {
  return [...xml.matchAll(/<(?:Latest|Committed|Uncommitted)>([^<]*)<\/(?:Latest|Committed|Uncommitted)>/g)].map((m) => m[1] ?? "");
}

/**
 * The upload half. The Azure SDK the runner uses may send the whole blob in one PUT, or stage
 * blocks and then commit a block list; both arrive here.
 */
actionsResultsRouter.put("/blobs/:kind/:id", async (c) => {
  const { row } = signedBlob(c);
  const comp = c.req.query("comp");
  const body = await c.req.arrayBuffer();

  if (comp === "block") {
    const id = c.req.query("blockid") ?? "";
    await Bun.write(join(`${row.path}.blocks`, blockName(id)), body);
    return c.body(null, 201);
  }
  if (comp === "blocklist") {
    const ids = blockListIds(new TextDecoder().decode(body));
    const writer = Bun.file(row.path).writer();
    for (const id of ids) writer.write(await Bun.file(join(`${row.path}.blocks`, blockName(id))).arrayBuffer());
    await writer.end();
    await Bun.$`rm -rf ${`${row.path}.blocks`}`.quiet().nothrow();
    return c.body(null, 201);
  }
  await Bun.write(row.path, body);
  return c.body(null, 201);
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
  const scope = requireJob(c, false);
  const { db } = ctxOf(c);
  const keys = (c.req.query("keys") ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const entry = lookupCache(db, scope.repo.id, cacheScopes(scope.run.ref, scope.repo.default_branch), c.req.query("version") ?? "", keys);
  if (!entry) return c.body(null, 204);
  return c.json({ cacheKey: entry.key, scope: entry.scope, archiveLocation: blobUrl(c, "caches", entry.id, "download") });
});

actionsCacheRouter.post("/_apis/artifactcache/caches", async (c) => {
  const scope = requireJob(c);
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as { key?: string; version?: string };
  const entry = await reserveCache(ctx.db, ctx.dataDir, {
    repoId: scope.repo.id,
    scope: cacheScope(scope.run.ref),
    key: String(body.key ?? ""),
    version: String(body.version ?? ""),
  });
  if (entry.finalized) throw new ApiError(409, "conflict", "A cache entry with that key and version already exists");
  return c.json({ cacheId: entry.id });
});

/** v3 uploads in ranges, so the bytes are written where the `Content-Range` says they belong. */
actionsCacheRouter.patch("/_apis/artifactcache/caches/:id", async (c) => {
  requireJob(c);
  const entry = getCache(ctxOf(c).db, Number(c.req.param("id")));
  if (!entry) throw new ApiError(404, "not_found", "Cache entry not found");
  const range = /bytes (\d+)-(\d+)/.exec(c.req.header("content-range") ?? "");
  const offset = range ? Number(range[1]) : 0;
  const body = Buffer.from(await c.req.arrayBuffer());
  const handle = await openFile(entry.path, offset === 0 ? "w+" : "r+").catch(async () => openFile(entry.path, "w+"));
  try {
    await handle.write(body, 0, body.length, offset);
  } finally {
    await handle.close();
  }
  return c.body(null, 204);
});

actionsCacheRouter.post("/_apis/artifactcache/caches/:id", async (c) => {
  requireJob(c);
  const { db } = ctxOf(c);
  const entry = getCache(db, Number(c.req.param("id")));
  if (!entry) throw new ApiError(404, "not_found", "Cache entry not found");
  await finalizeCache(db, entry);
  return c.body(null, 204);
});
