import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as protections from "../services/protections.ts";
import { ctxOf, parseId, requireRepo } from "./access.ts";
import { parseBody } from "./errors.ts";
import { paginate } from "./paginate.ts";

const flags = {
  block_force_push: z.boolean().optional(),
  block_deletion: z.boolean().optional(),
  require_pr: z.boolean().optional(),
  required_approvals: z.number().int().min(0).max(protections.MAX_REQUIRED_APPROVALS).optional(),
  require_codeowners: z.boolean().optional(),
};
const createBody = z.object({ pattern: z.string().min(1).max(200), ...flags });
const updateBody = z.object(flags);

export const protectionsRouter = new Hono<AppEnv>();

/** Branch protection is a repo-admin matter: readers get 404/403 through requireRepo. */
const admin = (c: Parameters<typeof requireRepo>[0]) => requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin").repo;

protectionsRouter.get("/repos/:owner/:repo/branch-protections", (c) => {
  const repo = admin(c);
  return c.json(paginate(c, protections.listProtections(ctxOf(c).db, repo.id)));
});

protectionsRouter.post("/repos/:owner/:repo/branch-protections", async (c) => {
  const repo = admin(c);
  return c.json(protections.createProtection(ctxOf(c).db, repo.id, await parseBody(c, createBody)), 201);
});

protectionsRouter.get("/repos/:owner/:repo/branch-protections/:id", (c) => {
  const repo = admin(c);
  return c.json(protections.getProtection(ctxOf(c).db, repo.id, parseId(c.req.param("id"))));
});

protectionsRouter.patch("/repos/:owner/:repo/branch-protections/:id", async (c) => {
  const repo = admin(c);
  return c.json(protections.updateProtection(ctxOf(c).db, repo.id, parseId(c.req.param("id")), await parseBody(c, updateBody)));
});

protectionsRouter.delete("/repos/:owner/:repo/branch-protections/:id", (c) => {
  const repo = admin(c);
  protections.deleteProtection(ctxOf(c).db, repo.id, parseId(c.req.param("id")));
  return c.body(null, 204);
});
