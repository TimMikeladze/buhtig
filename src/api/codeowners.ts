import { Hono } from "hono";
import type { AppEnv } from "../server.ts";
import { codeownersAt } from "../services/codeowners.ts";
import { ctxOf, requireRepo } from "./access.ts";

export const codeownersRouter = new Hono<AppEnv>();

/** The parsed CODEOWNERS rules at a ref (default: the default branch). Read-only. */
codeownersRouter.get("/repos/:owner/:repo/codeowners", async (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"));
  const { db, dataDir } = ctxOf(c);
  return c.json(await codeownersAt(db, dataDir, repo, c.req.query("ref")));
});
