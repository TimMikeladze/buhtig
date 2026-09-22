import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as issues from "../services/issues.ts";
import * as milestones from "../services/milestones.ts";
import { ctxOf, parseId, requireRepo } from "./access.ts";
import { parseBody, unauthorized } from "./errors.ts";
import { paginate } from "./paginate.ts";

const createBody = z.object({
  title: z.string().min(1),
  description: z.string().max(65536).optional(),
  due_on: z.string().max(40).nullable().optional(),
});
const patchBody = createBody.partial().extend({ state: z.enum(["open", "closed"]).optional() });

type C = Context<AppEnv>;

function load(c: C, need: "read" | "write", signedIn: boolean) {
  const { repo, permission, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), need);
  if (signedIn && !user) throw unauthorized();
  return { db: ctxOf(c).db, repo, actor: user ? { user, permission } : null };
}

/** Milestones are triage: every route here needs write. */
function loadWriter(c: C) {
  const { db, repo, actor } = load(c, "write", true);
  return { db, repo, actor: actor as issues.Actor };
}

const milestoneNumber = (c: C): number => parseId(c.req.param("number"));

export const milestonesRouter = new Hono<AppEnv>();

milestonesRouter.get("/repos/:owner/:repo/milestones", (c) => {
  const { db, repo } = load(c, "read", false);
  const state = c.req.query("state");
  return c.json(paginate(c, milestones.listMilestones(db, repo, state === "closed" || state === "all" ? state : "open")));
});

milestonesRouter.post("/repos/:owner/:repo/milestones", async (c) => {
  const { db, repo, actor } = loadWriter(c);
  return c.json(milestones.createMilestone(db, repo, actor, await parseBody(c, createBody)), 201);
});

milestonesRouter.get("/repos/:owner/:repo/milestones/:number", (c) => {
  const { db, repo } = load(c, "read", false);
  const found = milestones.getMilestone(db, repo, milestoneNumber(c));
  if (!found) return c.json({ error: { code: "not_found", message: "Milestone not found" } }, 404);
  return c.json(found);
});

milestonesRouter.patch("/repos/:owner/:repo/milestones/:number", async (c) => {
  const { db, repo } = loadWriter(c);
  return c.json(milestones.updateMilestone(db, repo, milestoneNumber(c), await parseBody(c, patchBody)));
});

milestonesRouter.delete("/repos/:owner/:repo/milestones/:number", (c) => {
  const { db, repo } = loadWriter(c);
  milestones.deleteMilestone(db, repo, milestoneNumber(c));
  return c.body(null, 204);
});
