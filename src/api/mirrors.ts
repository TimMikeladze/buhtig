import { Hono } from "hono";
import { publicUrlOf } from "../config.ts";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import type { AppEnv } from "../server.ts";
import { listReposForUser, permissionFor, type Repo } from "../services/repos.ts";
import {
  createRemote,
  deleteMirror,
  deleteRemote,
  getMirror,
  getRemote,
  listRemotes,
  mirrorJson,
  MIRROR_MODES,
  REMOTE_KINDS,
  setMirror,
  syncMirror,
  updateRemote,
  type Remote,
} from "../services/mirrors.ts";
import { callerOf, ctxOf, requireRepo } from "./access.ts";
import { forbidden, notFound, parseBody } from "./errors.ts";

export const mirrorBody = z.object({
  url: z.string().min(1).max(2000).optional(),
  remote: z.string().min(1).max(39).optional(),
  source: z.string().min(1).max(200).optional(),
  mode: z.enum(MIRROR_MODES).optional(),
  branch: z.string().min(1).max(200).nullable().optional(),
  interval_s: z.number().int().optional(),
  ttl_s: z.number().int().optional(),
});

const remoteBody = z.object({
  name: z.string().min(1).max(39),
  kind: z.enum(REMOTE_KINDS),
  base_url: z.string().min(1).max(2000).optional(),
  token: z.string().min(1).max(500).optional(),
});
const remotePatchBody = z.object({
  base_url: z.string().min(1).max(2000).optional(),
  token: z.string().max(500).nullable().optional(),
});

/** Remotes hold credentials, so the token is write-only: the API says whether one is set, never what it is. */
function remoteJson(remote: Remote) {
  return { id: remote.id, name: remote.name, kind: remote.kind, base_url: remote.base_url, has_token: remote.token !== null, created_at: remote.created_at };
}

function requireAdmin(c: Parameters<typeof callerOf>[0]) {
  const { user } = requireAuth(c);
  if (!user.is_admin) throw forbidden("Admin access required");
  return user;
}

export const mirrorsRouter = new Hono<AppEnv>();

/** Mirroring off: every replication route answers 404, as if the feature did not exist. */
export function requireMirrors(c: Parameters<typeof ctxOf>[0]): void {
  if (!ctxOf(c).features.mirrors) throw notFound("Mirroring is disabled on this server");
}

mirrorsRouter.use("/remotes", (c, next) => (requireMirrors(c), next()));
mirrorsRouter.use("/remotes/*", (c, next) => (requireMirrors(c), next()));
mirrorsRouter.use("/user/mirrors", (c, next) => (requireMirrors(c), next()));
mirrorsRouter.use("/repos/:owner/:repo/mirror", (c, next) => (requireMirrors(c), next()));
mirrorsRouter.use("/repos/:owner/:repo/mirror/*", (c, next) => (requireMirrors(c), next()));
mirrorsRouter.use("/federation/*", (c, next) => {
  const ctx = ctxOf(c);
  if (!ctx.features.federation || !ctx.features.mirrors) throw notFound("Federation is disabled on this server");
  return next();
});

mirrorsRouter.get("/remotes", (c) => {
  requireAdmin(c);
  return c.json(listRemotes(ctxOf(c).db).map(remoteJson));
});

mirrorsRouter.post("/remotes", async (c) => {
  requireAdmin(c);
  const body = await parseBody(c, remoteBody);
  return c.json(remoteJson(createRemote(ctxOf(c).db, body)), 201);
});

mirrorsRouter.patch("/remotes/:name", async (c) => {
  requireAdmin(c);
  const { db } = ctxOf(c);
  const remote = getRemote(db, c.req.param("name"));
  if (!remote) throw notFound("Remote not found");
  const body = await parseBody(c, remotePatchBody);
  return c.json(remoteJson(updateRemote(db, remote, body)));
});

mirrorsRouter.delete("/remotes/:name", (c) => {
  requireAdmin(c);
  const { db } = ctxOf(c);
  const remote = getRemote(db, c.req.param("name"));
  if (!remote) throw notFound("Remote not found");
  deleteRemote(db, remote);
  return c.body(null, 204);
});

mirrorsRouter.get("/repos/:owner/:repo/mirror", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  const mirror = getMirror(ctxOf(c).db, repo.id);
  if (!mirror) throw notFound("This repository is not a mirror");
  return c.json(mirrorJson(mirror, repo));
});

mirrorsRouter.put("/repos/:owner/:repo/mirror", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  const body = await parseBody(c, mirrorBody);
  const { db, dataDir } = ctxOf(c);
  const mirror = await setMirror(db, dataDir, repo.id, body, { allowInstanceCredentials: callerOf(c)?.is_admin === true });
  return c.json(mirrorJson(mirror, repo));
});

mirrorsRouter.delete("/repos/:owner/:repo/mirror", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  const { db, dataDir } = ctxOf(c);
  await deleteMirror(db, dataDir, repo.id);
  return c.body(null, 204);
});

mirrorsRouter.post("/repos/:owner/:repo/mirror/sync", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "write");
  const { db, dataDir } = ctxOf(c);
  const result = await syncMirror(db, dataDir, repo);
  const mirror = getMirror(db, repo.id);
  return c.json({ ...result, mirror: mirror ? mirrorJson(mirror, repo) : null }, result.ok ? 200 : 502);
});

/** Mirrors the caller can see, so an operator can check replication at a glance. */
mirrorsRouter.get("/user/mirrors", (c) => {
  const { user } = requireAuth(c);
  const { db } = ctxOf(c);
  const out: unknown[] = [];
  for (const repo of listReposForUser(db, user.id)) {
    const mirror = getMirror(db, repo.id);
    if (mirror) out.push(mirrorJson(mirror, repo));
  }
  return c.json(out);
});

/** Public repos of this instance, so another instance can discover and mirror them. */
export function federationRepos(db: ReturnType<typeof ctxOf>["db"], baseUrl: string) {
  const repos = db
    .query<Repo, []>(
      `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
              CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
         FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id
        WHERE r.visibility = 'public' ORDER BY owner, r.name`,
    )
    .all();
  return repos.filter((repo) => permissionFor(db, null, repo) !== "none").map((repo) => ({
    full_name: `${repo.owner}/${repo.name}`,
    description: repo.description,
    default_branch: repo.default_branch,
    clone_url: `${baseUrl}/${repo.owner}/${repo.name}.git`,
    created_at: repo.created_at,
  }));
}

mirrorsRouter.get("/federation/repos", (c) => {
  const ctx = ctxOf(c);
  return c.json(federationRepos(ctx.db, publicUrlOf(ctx)));
});
