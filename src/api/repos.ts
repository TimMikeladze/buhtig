import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import { atLeast, type Permission } from "../perm.ts";
import type { AppEnv } from "../server.ts";
import { getOrgRole, resolveOwner } from "../services/orgs.ts";
import {
  createRepo,
  createFork,
  deleteRepo,
  forksCount,
  listCollaborators,
  listForks,
  listReposByOwner,
  listReposForUser,
  permissionFor,
  removeCollaborator,
  repoTopics,
  setRepoTopics,
  setCollaborator,
  getRepoById,
  transferRepo,
  updateRepo,
  VISIBILITIES,
  type Repo,
} from "../services/repos.ts";
import { hasStar, listStarred, setStar, starCount, stargazers } from "../services/stars.ts";
import { getMirror, mirrorJson, setMirror, syncMirror } from "../services/mirrors.ts";
import { callerOf, ctxOf, requireRepo } from "./access.ts";
import { mirrorBody, requireMirrors } from "./mirrors.ts";
import { forbidden, notFound, parseBody, unauthorized } from "./errors.ts";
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
  archived: z.boolean().optional(),
  topics: z.array(z.string().min(1).max(50)).max(20).optional(),
});
const collaboratorBody = z.object({ permission: z.enum(["read", "write", "admin"]).optional().default("read") });

/** API shape of a repo; `permission` is the caller's own level. */
export function repoJson(db: Database, repo: Repo, permission: Permission, user?: { id: string } | null) {
  const parent = repo.forked_from_id !== null ? getRepoById(db, repo.forked_from_id) : null;
  return {
    id: repo.id,
    owner: repo.owner,
    owner_type: repo.owner_type,
    name: repo.name,
    full_name: `${repo.owner}/${repo.name}`,
    description: repo.description,
    visibility: repo.visibility,
    default_branch: repo.default_branch,
    archived: repo.archived === 1,
    fork: repo.forked_from_id !== null,
    parent: parent ? `${parent.owner}/${parent.name}` : null,
    forks_count: forksCount(db, repo.id),
    topics: repoTopics(db, repo.id),
    stargazers_count: starCount(db, repo.id),
    starred: user ? hasStar(db, user.id, repo.id) : false,
    created_at: repo.created_at,
    permission,
    /** The caller's grant ignoring the archived collapse: admins can still open settings to un-archive. */
    raw_permission: permissionFor(db, user ?? null, repo, true),
  };
}

/**
 * Attaches the mirror a create request asked for and does the first sync in the foreground, so a 201
 * means the replica is there. A failed first sync leaves the (empty) repo with `mirror.last_error` set.
 */
export async function attachMirror(c: Parameters<typeof ctxOf>[0], repo: Repo, input: z.infer<typeof mirrorBody>) {
  requireMirrors(c);
  const { db, dataDir } = ctxOf(c);
  await setMirror(db, dataDir, repo.id, input, { allowInstanceCredentials: callerOf(c)?.is_admin === true });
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
  return c.json(paginate(c, mine).map((r) => repoJson(db, r.repo, r.permission, user)));
});

reposRouter.post("/user/repos", async (c) => {
  const { user } = requireAuth(c);
  const body = await parseBody(c, createRepoBody);
  if (body.mirror) requireMirrors(c);
  const { db, dataDir } = ctxOf(c);
  const repo = await createRepo(db, dataDir, { kind: "user", id: user.id, name: user.username }, body);
  const mirror = body.mirror ? await attachMirror(c, repo, body.mirror) : null;
  return c.json({ ...repoJson(db, getRepoById(db, repo.id) ?? repo, "admin", user), mirror }, 201);
});

reposRouter.get("/users/:name/repos", (c) => {
  const { db } = ctxOf(c);
  const owner = resolveOwner(db, c.req.param("name"));
  if (!owner || owner.kind !== "user") throw notFound("User not found");
  const user = callerOf(c);
  const readable = listReposByOwner(db, owner)
    .map((repo) => ({ repo, permission: permissionFor(db, user, repo) }))
    .filter((r) => atLeast(r.permission, "read"));
  return c.json(paginate(c, readable).map((r) => repoJson(db, r.repo, r.permission, user)));
});

reposRouter.get("/repos/:owner/:repo", (c) => {
  const { repo, permission, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  return c.json(repoJson(ctxOf(c).db, repo, permission, user));
});

reposRouter.patch("/repos/:owner/:repo", async (c) => {
  // Read + a manual admin check that ignores the archived downgrade: an archived repo must still be un-archivable.
  const { repo, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  const { db, dataDir } = ctxOf(c);
  if (!user) throw unauthorized();
  if (!atLeast(permissionFor(db, user, repo, true), "admin")) throw forbidden("admin access required");
  const body = await parseBody(c, updateRepoBody);
  const updated = await updateRepo(db, dataDir, repo, body);
  return c.json(repoJson(db, updated, permissionFor(db, user, updated), user));
});

reposRouter.delete("/repos/:owner/:repo", async (c) => {
  // Read + manual admin ignoring the archived downgrade: an archived repo can still be deleted (GitHub allows it).
  const { repo, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  const { db, dataDir } = ctxOf(c);
  if (!user) throw unauthorized();
  if (!atLeast(permissionFor(db, user, repo, true), "admin")) throw forbidden("admin access required");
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
  return c.json(repoJson(db, moved, permissionFor(db, caller, moved), caller));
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

// ---- topics ----

reposRouter.get("/repos/:owner/:repo/topics", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  return c.json({ names: repoTopics(ctxOf(c).db, repo.id) });
});

const topicsBody = z.object({ names: z.array(z.string().min(1).max(50)).max(20) });

reposRouter.put("/repos/:owner/:repo/topics", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "write");
  return c.json({ names: setRepoTopics(ctxOf(c).db, repo.id, (await parseBody(c, topicsBody)).names) });
});

// ---- stars ----

reposRouter.get("/user/starred", (c) => {
  const { user } = requireAuth(c);
  const { db } = ctxOf(c);
  return c.json(paginate(c, listStarred(db, user.id).map((s) => ({ ...repoJson(db, s.repo, s.permission, user), starred_at: s.starred_at }))));
});

/** GitHub answers 204 / 404 here; that is exactly what the UI wants. */
reposRouter.get("/user/starred/:owner/:repo", (c) => {
  const { user } = requireAuth(c);
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  return c.body(null, hasStar(ctxOf(c).db, user.id, repo.id) ? 204 : 404);
});

for (const [method, on] of [["put", true], ["delete", false]] as const) {
  reposRouter[method]("/user/starred/:owner/:repo", (c) => {
    const { user } = requireAuth(c);
    const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "read");
    setStar(ctxOf(c).db, user.id, repo, on);
    return c.body(null, 204);
  });
}

reposRouter.get("/repos/:owner/:repo/stargazers", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  return c.json(paginate(c, stargazers(ctxOf(c).db, repo.id)));
});

// ---- forks ----

/** Anyone who can read a repo can fork it (GitHub's rule); the fork lands in the caller's namespace. */
reposRouter.post("/repos/:owner/:repo/forks", async (c) => {
  const { repo, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  if (!user) throw unauthorized();
  const { db, dataDir } = ctxOf(c);
  let owner: { kind: "user" | "org"; id: string; name: string } = { kind: "user", id: user.id, name: user.username };
  const body = (await c.req.text()).length === 0 ? {} : await parseBody(c, z.object({ organization: z.string().min(1).max(39).optional() }));
  if (body.organization) {
    const org = resolveOwner(db, body.organization);
    if (!org || org.kind !== "org") throw notFound(`No org named ${body.organization}`);
    if (getOrgRole(db, org.id, user.id) !== "owner") throw forbidden("You must be an owner of that org to fork into it");
    owner = { kind: "org", id: org.id, name: org.name };
  }
  const fork = await createFork(db, dataDir, repo, owner);
  return c.json(repoJson(db, fork, permissionFor(db, user, fork), user), 202);
});

reposRouter.get("/repos/:owner/:repo/forks", (c) => {
  const { repo, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  const { db } = ctxOf(c);
  const readable = listForks(db, repo)
    .map((fork) => ({ fork, permission: permissionFor(db, user, fork) }))
    .filter((f) => atLeast(f.permission, "read"));
  return c.json(paginate(c, readable).map((f) => repoJson(db, f.fork, f.permission, user)));
});
