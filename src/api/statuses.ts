import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as statuses from "../services/statuses.ts";
import { ctxOf, requireRepo } from "./access.ts";
import { notFound, parseBody, unauthorized } from "./errors.ts";

const body = z.object({
  state: z.enum(["error", "failure", "pending", "success"]),
  context: z.string().max(255).optional(),
  description: z.string().max(1000).optional(),
  target_url: z.string().max(2000).optional(),
});

export const statusesRouter = new Hono<AppEnv>();
statusesRouter.post("/repos/:owner/:repo/statuses/:sha", async (c) => {
  const { repo, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "write");
  if (!user) throw unauthorized();
  return c.json(statuses.createStatus(ctxOf(c).db, repo, c.req.param("sha"), user, await parseBody(c, body)), 201);
});

statusesRouter.get("/repos/:owner/:repo/commits/:sha/statuses", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  return c.json(statuses.listStatuses(ctxOf(c).db, repo, c.req.param("sha")));
});

statusesRouter.get("/repos/:owner/:repo/commits/:sha/status", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  const found = statuses.combinedStatus(ctxOf(c).db, repo, c.req.param("sha"));
  if (!found) throw notFound("No statuses for this commit");
  return c.json(found);
});

