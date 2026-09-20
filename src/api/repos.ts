import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import { atLeast, type Permission } from "../perm.ts";
import type { AppEnv } from "../server.ts";
import { getOrgRole, resolveOwner } from "../services/orgs.ts";
import {
  createRepo,
  deleteRepo,
  listCollaborators,
  listReposByOwner,
  listReposForUser,
  permissionFor,
  removeCollaborator,
  setCollaborator,
  getRepoById,
  transferRepo,
  updateRepo,
  VISIBILITIES,
  type Repo,
} from "../services/repos.ts";
import { getMirror, mirrorJson, setMirror, syncMirror } from "../services/mirrors.ts";
import { callerOf, ctxOf, requireRepo } from "./access.ts";
import { mirrorBody, requireMirrors } from "./mirrors.ts";
import { forbidden, notFound, parseBody } from "./errors.ts";
import { paginate } from "./paginate.ts";

export const createRepoBody = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  visibility: z.enum(VISIBILITIES).optional(),
  default_branch: z.string().min(1).max(200).optional(),
  /** Create the repo as a replica of an upstream instead of an empty repo. */
  mirror: mirrorBody.optional(),
});
const updateRepoBody = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  visibility: z.enum(VISIBILITIES).optional(),
  default_branch: z.string().min(1).max(200).optional(),
});
const collaboratorBody = z.object({ permission: z.enum(["read", "write", "admin"]).optional().default("read") });

/** API shape of a repo; `permission` is the caller's own level. */
export function repoJson(repo: Repo, permission: Permission) {
  return {
    id: repo.id,
    owner: repo.owner,
    owner_type: repo.owner_type,
    name: repo.name,
    full_name: `${repo.owner}/${repo.name}`,
    description: repo.description,
    visibility: repo.visibility,
    default_branch: repo.default_branch,
    created_at: repo.created_at,
    permission,
  };
}

/**
 * Attaches the mirror a create request asked for and does the first sync in the foreground, so a 201
 * means the replica is there. A failed first sync leaves the (empty) repo with `mirror.last_error` set.
 */
export async function attachMirror(c: Parameters<typeof ctxOf>[0], repo: Repo, input: z.infer<typeof mirrorBody>) {
  requireMirrors(c);
  const { db, dataDir } = ctxOf(c);
  await setMirror(db, repo.id, input);
  await syncMirror(db, dataDir, repo);
  const mirror = getMirror(db, repo.id);
  return mirror ? mirrorJson(mirror, repo) : null;
}

export const reposRouter = new Hono<AppEnv>();

reposRouter.get("/user/repos", (c) => {
  const { user } = requireAuth(c);
  const { db } = ctxOf(c);
  const mine = listReposForUser(db, user.id)
    .map((repo) => ({ repo, permission: permissionFor(db, user, repo) }))
    .filter((r) => atLeast(r.permission, "read"));
  return c.json(paginate(c, mine).map((r) => repoJson(r.repo, r.permission)));
});

reposRouter.post("/user/repos", async (c) => {
  const { user } = requireAuth(c);
  const body = await parseBody(c, createRepoBody);
  if (body.mirror) requireMirrors(c);
  const { db, dataDir } = ctxOf(c);
  const repo = await createRepo(db, dataDir, { kind: "user", id: user.id, name: user.username }, body);
  const mirror = body.mirror ? await attachMirror(c, repo, body.mirror) : null;
  return c.json({ ...repoJson(getRepoById(db, repo.id) ?? repo, "admin"), mirror }, 201);
});

reposRouter.get("/users/:name/repos", (c) => {
  const { db } = ctxOf(c);
  const owner = resolveOwner(db, c.req.param("name"));
  if (!owner || owner.kind !== "user") throw notFound("User not found");
  const user = callerOf(c);
  const readable = listReposByOwner(db, owner)
    .map((repo) => ({ repo, permission: permissionFor(db, user, repo) }))
    .filter((r) => atLeast(r.permission, "read"));
  return c.json(paginate(c, readable).map((r) => repoJson(r.repo, r.permission)));
});

reposRouter.get("/repos/:owner/:repo", (c) => {
  const { repo, permission } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  return c.json(repoJson(repo, permission));
});

reposRouter.patch("/repos/:owner/:repo", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  const body = await parseBody(c, updateRepoBody);
  const { db, dataDir } = ctxOf(c);
  const updated = await updateRepo(db, dataDir, repo, body);
  return c.json(repoJson(updated, permissionFor(db, callerOf(c), updated)));
});

reposRouter.delete("/repos/:owner/:repo", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  const { db, dataDir } = ctxOf(c);
  await deleteRepo(db, dataDir, repo);
  return c.body(null, 204);
});

const transferBody = z.object({ owner: z.string().min(1).max(39) });

/**
 * Hands the repo to another user or org. The caller must be admin on the repo and, for the new owner,
 * that user themselves or an owner of that org.
 */
reposRouter.post("/repos/:owner/:repo/transfer", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  const caller = callerOf(c);
  if (!caller) throw notFound("Repository not found");
  const body = await parseBody(c, transferBody);
  const { db, dataDir } = ctxOf(c);
  const target = resolveOwner(db, body.owner);
  if (!target) throw notFound(`No user or org named ${body.owner}`);
  if (target.kind === "user") {
    if (target.id !== caller.id) throw forbidden("You can only transfer a repo to yourself or to an org you own");
  } else if (getOrgRole(db, target.id, caller.id) !== "owner") {
    throw forbidden("You must be an owner of the receiving org");
  }
  const moved = await transferRepo(db, dataDir, repo, target);
  return c.json(repoJson(moved, permissionFor(db, caller, moved)));
});

reposRouter.get("/repos/:owner/:repo/collaborators", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "write");
  return c.json(paginate(c, listCollaborators(ctxOf(c).db, repo.id)));
});

reposRouter.put("/repos/:owner/:repo/collaborators/:username", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  const body = await parseBody(c, collaboratorBody);
  return c.json(setCollaborator(ctxOf(c).db, repo, c.req.param("username"), body.permission));
});

reposRouter.delete("/repos/:owner/:repo/collaborators/:username", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin");
  removeCollaborator(ctxOf(c).db, repo, c.req.param("username"));
  return c.body(null, 204);
});
