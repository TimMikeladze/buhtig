import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as releases from "../services/releases.ts";
import { ctxOf, parseId, requireRepo } from "./access.ts";
import { notFound, parseBody, unauthorized } from "./errors.ts";
import { paginate } from "./paginate.ts";
import { streamToFile } from "./upload.ts";

const createBody = z.object({
  tag_name: z.string().min(1).max(200),
  target_commitish: z.string().max(200).optional(),
  name: z.string().max(256).optional(),
  body: z.string().max(65536).optional(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
});
const patchBody = createBody.partial().omit({ tag_name: true, target_commitish: true });

type C = Context<AppEnv>;

/** Releases are triage: write to create or change, read to list and download. */
function load(c: C, need: "read" | "write") {
  const { repo, permission, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), need);
  return { db: ctxOf(c).db, dataDir: ctxOf(c).dataDir, repo, user, permission };
}

function loadWriter(c: C) {
  const { db, dataDir, repo, permission, user } = load(c, "write");
  if (!user) throw unauthorized();
  return { db, dataDir, repo, actor: user, permission };
}

const id = (c: C): number => parseId(c.req.param("id"));

export const releasesRouter = new Hono<AppEnv>();

releasesRouter.get("/repos/:owner/:repo/releases", (c) => {
  const { db, repo, user } = load(c, "read");
  return c.json(paginate(c, releases.listReleases(db, repo, user)));
});

releasesRouter.post("/repos/:owner/:repo/releases", async (c) => {
  const { db, dataDir, repo, actor } = loadWriter(c);
  return c.json(await releases.createRelease(db, dataDir, repo, actor, await parseBody(c, createBody)), 201);
});

releasesRouter.get("/repos/:owner/:repo/releases/latest", (c) => {
  const { db, repo } = load(c, "read");
  const found = releases.latestRelease(db, repo);
  if (!found) throw notFound("No published releases");
  return c.json(found);
});

releasesRouter.get("/repos/:owner/:repo/releases/tags/:tag", (c) => {
  const { db, repo, user } = load(c, "read");
  const found = releases.releaseByTag(db, repo, c.req.param("tag"), user);
  if (!found) throw notFound("Release not found");
  return c.json(found);
});

releasesRouter.get("/repos/:owner/:repo/releases/:id", (c) => {
  const { db, repo, user } = load(c, "read");
  const found = releases.getRelease(db, repo, id(c), user);
  if (!found) throw notFound("Release not found");
  return c.json(found);
});

releasesRouter.patch("/repos/:owner/:repo/releases/:id", async (c) => {
  const { db, repo } = loadWriter(c);
  return c.json(releases.updateRelease(db, repo, id(c), await parseBody(c, patchBody)));
});

releasesRouter.delete("/repos/:owner/:repo/releases/:id", (c) => {
  const { db, repo } = loadWriter(c);
  releases.deleteRelease(db, repo, id(c));
  return c.body(null, 204);
});

// ---- assets: upload as a raw body with ?name=, download by asset id ----

releasesRouter.post("/repos/:owner/:repo/releases/:id/assets", async (c) => {
  const { db, dataDir, repo, actor } = loadWriter(c);
  const releaseId = id(c);
  if (!releases.getRelease(db, repo, releaseId, actor)) throw notFound("Release not found");
  const name = c.req.query("name") ?? "";
  const declared = Number(c.req.header("content-length"));
  if (declared > releases.MAX_ASSET_BYTES) throw new HTTPException(413, { message: "Assets are at most 64 MiB" });
  const temporary = join(dataDir, "tmp", "release-uploads", crypto.randomUUID());
  try {
    await streamToFile(c.req.raw.body, temporary, releases.MAX_ASSET_BYTES);
    // SQLite stores the asset as a blob; only a complete, bounded upload reaches this allocation.
    const bytes = new Uint8Array(await Bun.file(temporary).arrayBuffer());
    return c.json(releases.uploadAsset(db, repo, releaseId, actor, name, c.req.header("content-type") ?? "", bytes), 201);
  } finally {
    await rm(temporary, { force: true });
  }
});

releasesRouter.get("/repos/:owner/:repo/releases/assets/:id", (c) => {
  const { db, repo, user } = load(c, "read");
  const asset = releases.assetBytes(db, repo, parseId(c.req.param("id")), user);
  if (!asset) throw notFound("Asset not found");
  return new Response(new Blob([asset.data]), {
    headers: {
      "content-type": asset.content_type,
      "content-length": String(asset.data.byteLength),
      "content-disposition": `attachment; filename="${asset.name.replace(/"/g, "")}"`,
      "x-content-type-options": "nosniff",
    },
  });
});

releasesRouter.delete("/repos/:owner/:repo/releases/assets/:id", (c) => {
  const { db, repo } = loadWriter(c);
  releases.deleteAsset(db, repo, parseId(c.req.param("id")));
  return c.body(null, 204);
});
