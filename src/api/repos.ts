import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import { atLeast, type Permission } from "../perm.ts";
import type { AppEnv } from "../server.ts";
import { resolveOwner } from "../services/orgs.ts";
import {
  createRepo,
  deleteRepo,
  listCollaborators,
  listReposByOwner,
  listReposForUser,
  permissionFor,
  removeCollaborator,
  setCollaborator,
  updateRepo,
  VISIBILITIES,
  type Repo,
} from "../services/repos.ts";
import { callerOf, ctxOf, requireRepo } from "./access.ts";
import { notFound, parseBody } from "./errors.ts";
import { paginate } from "./paginate.ts";

export const createRepoBody = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  visibility: z.enum(VISIBILITIES).optional(),
  default_branch: z.string().min(1).max(200).optional(),
});
const updateRepoBody = z.object({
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
  const { db, dataDir } = ctxOf(c);
  const repo = await createRepo(db, dataDir, { kind: "user", id: user.id, name: user.username }, body);
  return c.json(repoJson(repo, "admin"), 201);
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
