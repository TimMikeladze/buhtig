import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as hooks from "../services/webhooks.ts";
import { ctxOf, parseId, requireRepo } from "./access.ts";
import { parseBody } from "./errors.ts";
import { pageParams, setPageLinks } from "./paginate.ts";

const fields = {
  url: z.string().min(1).max(2000),
  secret: z.string().max(200),
  events: z.array(z.string()).max(20),
  active: z.boolean(),
};
const createBody = z.object({ url: fields.url, secret: fields.secret.optional(), events: fields.events.optional(), active: fields.active.optional() });
const updateBody = z.object({ url: fields.url.optional(), secret: fields.secret.optional(), events: fields.events.optional(), active: fields.active.optional() });

export const webhooksRouter = new Hono<AppEnv>();

/** Webhooks (and their delivery logs) are a repo-admin matter: readers get 403, unreadable repos 404. */
const admin = (c: Parameters<typeof requireRepo>[0]) => requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin").repo;

webhooksRouter.get("/repos/:owner/:repo/hooks", (c) => {
  const repo = admin(c);
  return c.json(hooks.listWebhooks(ctxOf(c).db, repo.id));
});

webhooksRouter.post("/repos/:owner/:repo/hooks", async (c) => {
  const repo = admin(c);
  return c.json(await hooks.createWebhook(ctxOf(c).db, repo.id, await parseBody(c, createBody)), 201);
});

webhooksRouter.get("/repos/:owner/:repo/hooks/:id", (c) => {
  const repo = admin(c);
  return c.json(hooks.getWebhook(ctxOf(c).db, repo.id, parseId(c.req.param("id"))));
});

webhooksRouter.patch("/repos/:owner/:repo/hooks/:id", async (c) => {
  const repo = admin(c);
  return c.json(await hooks.updateWebhook(ctxOf(c).db, repo.id, parseId(c.req.param("id")), await parseBody(c, updateBody)));
});

webhooksRouter.delete("/repos/:owner/:repo/hooks/:id", (c) => {
  const repo = admin(c);
  hooks.deleteWebhook(ctxOf(c).db, repo.id, parseId(c.req.param("id")));
  return c.body(null, 204);
});

webhooksRouter.get("/repos/:owner/:repo/hooks/:id/deliveries", (c) => {
  const repo = admin(c);
  const { db } = ctxOf(c);
  const id = parseId(c.req.param("id"));
  hooks.getWebhook(db, repo.id, id);
  const { page, perPage } = pageParams(c);
  const rows = hooks.listDeliveries(db, id, perPage + 1, (page - 1) * perPage);
  setPageLinks(c, page, perPage, rows.length > perPage);
  return c.json(rows.slice(0, perPage));
});

webhooksRouter.get("/repos/:owner/:repo/hooks/:id/deliveries/:delivery", (c) => {
  const repo = admin(c);
  const { db } = ctxOf(c);
  const id = parseId(c.req.param("id"));
  hooks.getWebhook(db, repo.id, id);
  return c.json(hooks.getDelivery(db, id, parseId(c.req.param("delivery"))));
});

/** Sends a stored delivery again as a new delivery; answers 202 with it while it is delivered in the background. */
webhooksRouter.post("/repos/:owner/:repo/hooks/:id/deliveries/:delivery/redeliver", (c) => {
  const repo = admin(c);
  const ctx = ctxOf(c);
  return c.json(ctx.webhooks.redeliver(repo, parseId(c.req.param("id")), parseId(c.req.param("delivery"))), 202);
});
