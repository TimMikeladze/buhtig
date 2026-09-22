import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as issues from "../services/issues.ts";
import { ctxOf, parseId, requireRepo } from "./access.ts";
import { forbidden, parseBody, unauthorized } from "./errors.ts";
import { paginate } from "./paginate.ts";

const names = z.array(z.string().min(1).max(100)).max(100);
const createIssueBody = z.object({
  title: z.string().max(1000),
  body: z.string().optional(),
  labels: names.optional(),
  assignees: names.optional(),
  milestone: z.number().int().positive().optional(),
});
const updateIssueBody = z.object({
  title: z.string().max(1000).optional(),
  body: z.string().optional(),
  state: z.enum(["open", "closed"]).optional(),
  labels: names.optional(),
  assignees: names.optional(),
  milestone: z.number().int().positive().nullable().optional(),
});
const labelBody = z.object({ name: z.string().min(1), color: z.string().optional(), description: z.string().max(500).optional() });
const labelPatchBody = labelBody.partial();
const labelsBody = z.object({ labels: names });
const assigneesBody = z.object({ assignees: names });
const commentBody = z.object({ body: z.string() });

type C = Context<AppEnv>;

/** Loads the repo (404 when unreadable) and, for writes, insists on a signed-in caller (401). */
function load(c: C, need: "read" | "write" | "admin", signedIn: boolean) {
  const { repo, permission, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), need);
  if (signedIn && !user) throw unauthorized();
  return { db: ctxOf(c).db, repo, actor: user ? { user, permission } : null };
}

/** Like `load` for routes that act as a signed-in user. Actual permission checks live in the service. */
function loadActor(c: C) {
  const { db, repo, actor } = load(c, "read", true);
  if (repo.archived === 1) throw forbidden("This repository is archived and read-only");
  return { db, repo, actor: actor as issues.Actor };
}

const number = (c: C): number => parseId(c.req.param("n"));

export const issuesRouter = new Hono<AppEnv>();

// ---- labels ----

issuesRouter.get("/repos/:owner/:repo/labels", (c) => {
  const { db, repo } = load(c, "read", false);
  return c.json(paginate(c, issues.listLabels(db, repo)));
});

issuesRouter.post("/repos/:owner/:repo/labels", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.createLabel(db, repo, actor, await parseBody(c, labelBody)), 201);
});

issuesRouter.get("/repos/:owner/:repo/labels/:name", (c) => {
  const { db, repo } = load(c, "read", false);
  const label = issues.getLabel(db, repo, c.req.param("name"));
  if (!label) return c.json({ error: { code: "not_found", message: "Label not found" } }, 404);
  return c.json(label);
});

issuesRouter.patch("/repos/:owner/:repo/labels/:name", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.updateLabel(db, repo, actor, c.req.param("name"), await parseBody(c, labelPatchBody)));
});

issuesRouter.delete("/repos/:owner/:repo/labels/:name", (c) => {
  const { db, repo, actor } = loadActor(c);
  issues.deleteLabel(db, repo, actor, c.req.param("name"));
  return c.body(null, 204);
});

// ---- issues ----

issuesRouter.get("/repos/:owner/:repo/issues", (c) => {
  const { db, repo } = load(c, "read", false);
  const q = (k: string): string | undefined => c.req.query(k) || undefined;
  const state = q("state");
  const sort = q("sort");
  const direction = q("direction");
  const filter: issues.IssueFilter = {
    state: state === "closed" || state === "all" ? state : "open",
    labels: q("labels")?.split(",").map((s) => s.trim()).filter(Boolean),
    assignee: q("assignee"),
    creator: q("creator"),
    milestone: q("milestone"),
    sort: sort === "updated" || sort === "comments" ? sort : "created",
    direction: direction === "asc" ? "asc" : "desc",
  };
  return c.json(paginate(c, issues.listIssues(db, repo, filter)));
});

issuesRouter.post("/repos/:owner/:repo/issues", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.createIssue(db, repo, actor, await parseBody(c, createIssueBody)), 201);
});

issuesRouter.get("/repos/:owner/:repo/issues/:n", (c) => {
  const { db, repo } = load(c, "read", false);
  return c.json(issues.getIssue(db, repo, number(c)));
});

issuesRouter.patch("/repos/:owner/:repo/issues/:n", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.updateIssue(db, repo, actor, number(c), await parseBody(c, updateIssueBody)));
});

issuesRouter.post("/repos/:owner/:repo/issues/:n/close", (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.closeIssue(db, repo, actor, number(c)));
});

issuesRouter.post("/repos/:owner/:repo/issues/:n/reopen", (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.reopenIssue(db, repo, actor, number(c)));
});

// ---- labels and assignees on an issue ----

issuesRouter.get("/repos/:owner/:repo/issues/:n/labels", (c) => {
  const { db, repo } = load(c, "read", false);
  return c.json(issues.getIssue(db, repo, number(c)).labels);
});

issuesRouter.post("/repos/:owner/:repo/issues/:n/labels", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.addLabels(db, repo, actor, number(c), (await parseBody(c, labelsBody)).labels));
});

issuesRouter.put("/repos/:owner/:repo/issues/:n/labels", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.updateIssue(db, repo, actor, number(c), { labels: (await parseBody(c, labelsBody)).labels }).labels);
});

issuesRouter.delete("/repos/:owner/:repo/issues/:n/labels/:name", (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.removeLabel(db, repo, actor, number(c), c.req.param("name")));
});

issuesRouter.post("/repos/:owner/:repo/issues/:n/assignees", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.addAssignees(db, repo, actor, number(c), (await parseBody(c, assigneesBody)).assignees), 201);
});

issuesRouter.delete("/repos/:owner/:repo/issues/:n/assignees", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.removeAssignees(db, repo, actor, number(c), (await parseBody(c, assigneesBody)).assignees));
});

// ---- comments ----

issuesRouter.get("/repos/:owner/:repo/issues/:n/comments", (c) => {
  const { db, repo } = load(c, "read", false);
  return c.json(paginate(c, issues.listComments(db, repo, number(c))));
});

issuesRouter.post("/repos/:owner/:repo/issues/:n/comments", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.createComment(db, repo, actor, number(c), (await parseBody(c, commentBody)).body), 201);
});

issuesRouter.get("/repos/:owner/:repo/issues/:n/comments/:id", (c) => {
  const { db, repo } = load(c, "read", false);
  return c.json(issues.getComment(db, repo, number(c), parseId(c.req.param("id"))));
});

issuesRouter.patch("/repos/:owner/:repo/issues/:n/comments/:id", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json(issues.updateComment(db, repo, actor, number(c), parseId(c.req.param("id")), (await parseBody(c, commentBody)).body));
});

issuesRouter.delete("/repos/:owner/:repo/issues/:n/comments/:id", (c) => {
  const { db, repo, actor } = loadActor(c);
  issues.deleteComment(db, repo, actor, number(c), parseId(c.req.param("id")));
  return c.body(null, 204);
});
