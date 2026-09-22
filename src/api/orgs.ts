import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import { atLeast } from "../perm.ts";
import type { AppEnv } from "../server.ts";
import * as orgs from "../services/orgs.ts";
import { createRepo, getRepoById, listReposByOwner, permissionFor } from "../services/repos.ts";
import { getUserByUsername } from "../services/users.ts";
import { callerOf, ctxOf, loadOrg, requireOrgMember, requireOrgOwner } from "./access.ts";
import { forbidden, notFound, parseBody } from "./errors.ts";
import { paginate } from "./paginate.ts";
import { requireMirrors } from "./mirrors.ts";
import { attachMirror, createRepoBody, repoJson } from "./repos.ts";

const createOrgBody = z.object({
  name: z.string().min(1).max(39),
  description: z.string().max(500).optional(),
});
const updateOrgBody = z.object({ description: z.string().max(500).optional() });
const memberBody = z.object({ role: z.enum(["owner", "member"]).optional().default("member") });

export const orgsRouter = new Hono<AppEnv>();

orgsRouter.get("/orgs", (c) => {
  const { user } = requireAuth(c);
  return c.json(paginate(c, orgs.listOrgsForUser(ctxOf(c).db, user.id)));
});

orgsRouter.post("/orgs", async (c) => {
  const { user } = requireAuth(c);
  const body = await parseBody(c, createOrgBody);
  return c.json(orgs.createOrg(ctxOf(c).db, user, body), 201);
});

orgsRouter.get("/orgs/:org", (c) => c.json(loadOrg(c, c.req.param("org"))));

orgsRouter.patch("/orgs/:org", async (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  const body = await parseBody(c, updateOrgBody);
  return c.json(orgs.updateOrg(ctxOf(c).db, org, body));
});

orgsRouter.delete("/orgs/:org", async (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  const { db, dataDir } = ctxOf(c);
  await orgs.deleteOrg(db, dataDir, org);
  return c.body(null, 204);
});

orgsRouter.get("/orgs/:org/members", (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgMember(c, org);
  return c.json(paginate(c, orgs.listMembers(ctxOf(c).db, org.id)));
});

orgsRouter.put("/orgs/:org/members/:username", async (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  const body = await parseBody(c, memberBody);
  return c.json(orgs.setMember(ctxOf(c).db, org, c.req.param("username"), body.role));
});

orgsRouter.delete("/orgs/:org/members/:username", (c) => {
  const org = loadOrg(c, c.req.param("org"));
  const { db } = ctxOf(c);
  const { user, role } = requireOrgMember(c, org);
  const target = getUserByUsername(db, c.req.param("username"));
  if (!target) throw notFound("User not found");
  // Owners remove anyone; members may only leave.
  if (role !== "owner" && target.id !== user.id) throw forbidden("Org owner access required");
  orgs.removeMember(db, org, target);
  return c.body(null, 204);
});

orgsRouter.get("/orgs/:org/repos", (c) => {
  const org = loadOrg(c, c.req.param("org"));
  const { db } = ctxOf(c);
  const user = callerOf(c);
  const readable = listReposByOwner(db, { kind: "org", id: org.id, name: org.name })
    .map((repo) => ({ repo, permission: permissionFor(db, user, repo) }))
    .filter((r) => atLeast(r.permission, "read"));
  return c.json(paginate(c, readable).map((r) => repoJson(db, r.repo, r.permission, user)));
});

orgsRouter.post("/orgs/:org/repos", async (c) => {
  const org = loadOrg(c, c.req.param("org"));
  const owner = requireOrgOwner(c, org);
  const body = await parseBody(c, createRepoBody);
  if (body.mirror) requireMirrors(c);
  const { db, dataDir } = ctxOf(c);
  const repo = await createRepo(db, dataDir, { kind: "org", id: org.id, name: org.name }, body);
  const mirror = body.mirror ? await attachMirror(c, repo, body.mirror) : null;
  return c.json({ ...repoJson(db, getRepoById(db, repo.id) ?? repo, "admin", owner), mirror }, 201);
});

