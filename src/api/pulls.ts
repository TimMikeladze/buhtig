import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as issues from "../services/issues.ts";
import * as pulls from "../services/pulls.ts";
import { ctxOf, parseId, requireRepo } from "./access.ts";
import { forbidden, parseBody, unauthorized } from "./errors.ts";
import { paginate } from "./paginate.ts";

const createBody = z.object({
  title: z.string().max(1000),
  body: z.string().optional(),
  head: z.string().min(1).max(250),
  base: z.string().min(1).max(250).optional(),
  draft: z.boolean().optional(),
});
const updateBody = z.object({
  title: z.string().max(1000).optional(),
  body: z.string().optional(),
  state: z.enum(["open", "closed"]).optional(),
  draft: z.boolean().optional(),
});
const reviewBody = z.object({ event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]), body: z.string().optional() });
const reviewersBody = z.object({ reviewers: z.array(z.string().min(1).max(100)).max(20) });
const mergeBody = z.object({
  merge_method: z.enum(["merge", "squash"]).optional(),
  commit_title: z.string().max(1000).optional(),
  commit_message: z.string().max(65536).optional(),
  sha: z.string().max(64).optional(),
});
const commentBody = z.object({ body: z.string() });

type C = Context<AppEnv>;

/** Loads the repo (404 when unreadable). Routes that act as a user insist on being signed in (401). */
function load(c: C, signedIn: boolean) {
  const { repo, permission, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "read");
  if (signedIn && !user) throw unauthorized();
  return { ctx: ctxOf(c), db: ctxOf(c).db, dataDir: ctxOf(c).dataDir, repo, actor: user ? { user, permission } : null };
}

function loadActor(c: C) {
  const l = load(c, true);
  if (l.repo.archived === 1) throw forbidden("This repository is archived and read-only");
  return { ...l, actor: l.actor as issues.Actor };
}

const number = (c: C): number => parseId(c.req.param("n"));

export const pullsRouter = new Hono<AppEnv>();

pullsRouter.get("/repos/:owner/:repo/pulls", async (c) => {
  const { db, dataDir, repo } = load(c, false);
  const q = (k: string): string | undefined => c.req.query(k) || undefined;
  const state = q("state");
  const filter: pulls.PullFilter = {
    state: state === "closed" || state === "all" ? state : "open",
    head: q("head"),
    base: q("base"),
    sort: q("sort") === "updated" ? "updated" : "created",
    direction: q("direction") === "asc" ? "asc" : "desc",
  };
  return c.json(paginate(c, await pulls.listPulls(db, dataDir, repo, filter)));
});

pullsRouter.post("/repos/:owner/:repo/pulls", async (c) => {
  const { db, dataDir, repo, actor } = loadActor(c);
  return c.json(await pulls.createPull(db, dataDir, repo, actor, await parseBody(c, createBody)), 201);
});

pullsRouter.get("/repos/:owner/:repo/pulls/:n", async (c) => {
  const { db, dataDir, repo } = load(c, false);
  return c.json(await pulls.getPull(db, dataDir, repo, number(c)));
});

pullsRouter.patch("/repos/:owner/:repo/pulls/:n", async (c) => {
  const { db, dataDir, repo, actor } = loadActor(c);
  return c.json(await pulls.updatePull(db, dataDir, repo, actor, number(c), await parseBody(c, updateBody)));
});

pullsRouter.post("/repos/:owner/:repo/pulls/:n/close", async (c) => {
  const { db, dataDir, repo, actor } = loadActor(c);
  return c.json(await pulls.closePull(db, dataDir, repo, actor, number(c)));
});

pullsRouter.post("/repos/:owner/:repo/pulls/:n/reopen", async (c) => {
  const { db, dataDir, repo, actor } = loadActor(c);
  return c.json(await pulls.reopenPull(db, dataDir, repo, actor, number(c)));
});

pullsRouter.get("/repos/:owner/:repo/pulls/:n/files", async (c) => {
  const { db, dataDir, repo } = load(c, false);
  return c.json(paginate(c, await pulls.listPullFiles(db, dataDir, repo, number(c))));
});

pullsRouter.get("/repos/:owner/:repo/pulls/:n/commits", async (c) => {
  const { db, dataDir, repo } = load(c, false);
  return c.json(paginate(c, await pulls.listPullCommits(db, dataDir, repo, number(c))));
});

// ---- reviews ----

pullsRouter.get("/repos/:owner/:repo/pulls/:n/reviews", (c) => {
  const { db, repo } = load(c, false);
  return c.json(paginate(c, pulls.listReviews(db, repo, number(c))));
});

pullsRouter.post("/repos/:owner/:repo/pulls/:n/reviews", async (c) => {
  const { db, dataDir, repo, actor } = loadActor(c);
  return c.json(await pulls.createReview(db, dataDir, repo, actor, number(c), await parseBody(c, reviewBody)), 201);
});

// ---- review requests ----

pullsRouter.post("/repos/:owner/:repo/pulls/:n/requested_reviewers", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json({ reviewers: pulls.requestReviewers(db, repo, actor, number(c), (await parseBody(c, reviewersBody)).reviewers) }, 201);
});

pullsRouter.delete("/repos/:owner/:repo/pulls/:n/requested_reviewers", async (c) => {
  const { db, repo, actor } = loadActor(c);
  return c.json({ reviewers: pulls.requestReviewers(db, repo, actor, number(c), (await parseBody(c, reviewersBody)).reviewers, true) });
});

// ---- comments (the conversation on a pull request is its issue comments) ----

pullsRouter.get("/repos/:owner/:repo/pulls/:n/comments", (c) => {
  const { db, repo } = load(c, false);
  pulls.assertPull(db, repo, number(c));
  return c.json(paginate(c, issues.listComments(db, repo, number(c))));
});

pullsRouter.post("/repos/:owner/:repo/pulls/:n/comments", async (c) => {
  const { db, repo, actor } = loadActor(c);
  pulls.assertPull(db, repo, number(c));
  return c.json(issues.createComment(db, repo, actor, number(c), (await parseBody(c, commentBody)).body), 201);
});

// ---- merge ----

pullsRouter.get("/repos/:owner/:repo/pulls/:n/merge", async (c) => {
  const { db, dataDir, repo } = load(c, false);
  const pr = await pulls.getPull(db, dataDir, repo, number(c));
  if (!pr.merged) return c.json({ error: { code: "not_found", message: "Pull request has not been merged" } }, 404);
  return c.body(null, 204);
});

pullsRouter.put("/repos/:owner/:repo/pulls/:n/merge", async (c) => {
  const { ctx, repo, actor } = loadActor(c);
  const input = await parseBody(c, mergeBody);
  const { merge_method, ...rest } = input;
  return c.json(await pulls.mergePull(ctx, repo, actor, number(c), { ...rest, method: merge_method }));
});

pullsRouter.post("/repos/:owner/:repo/pulls/:n/merge", async (c) => {
  const { ctx, repo, actor } = loadActor(c);
  const { merge_method, ...rest } = await parseBody(c, mergeBody);
  return c.json(await pulls.mergePull(ctx, repo, actor, number(c), { ...rest, method: merge_method }));
});
