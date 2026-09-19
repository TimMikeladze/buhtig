import { Hono } from "hono";
import { z } from "zod";
import { safeEqual } from "../auth/compare.ts";
import type { AppEnv } from "../server.ts";
import { checkPush, quarantineEnv } from "../services/protections.ts";
import { getRepoById, repoDir } from "../services/repos.ts";
import { ApiError, notFound, parseBody } from "./errors.ts";
import { ctxOf } from "./access.ts";

const sha = z.string().regex(/^[0-9a-f]{40,64}$/);
const preReceiveBody = z.object({
  repo_id: z.number().int().positive(),
  pusher: z.string().nullable(),
  updates: z.array(z.object({ ref: z.string().min(1).max(500), old: sha.nullable(), new: sha.nullable() })).max(10_000),
  object_dir: z.string().nullable().optional(),
  alternate_object_dirs: z.string().nullable().optional(),
});

/** Endpoints for bunhub's own processes (the git hooks). Guarded by the per-process secret, not by user credentials. */
export const internalRouter = new Hono<AppEnv>();

internalRouter.post("/pre-receive", async (c) => {
  const ctx = ctxOf(c);
  const given = c.req.header("x-bunhub-internal-secret") ?? "";
  if (!safeEqual(given, ctx.internalSecret)) throw new ApiError(403, "forbidden", "Forbidden");
  const body = await parseBody(c, preReceiveBody);
  const repo = getRepoById(ctx.db, body.repo_id);
  if (!repo) throw notFound("Repository not found");
  const env = quarantineEnv(repoDir(ctx.dataDir, repo), body.object_dir ?? null, body.alternate_object_dirs ?? null);
  const rejections = await checkPush(ctx, repo, body.updates, env);
  return c.json({ allowed: rejections.length === 0, rejections });
});
