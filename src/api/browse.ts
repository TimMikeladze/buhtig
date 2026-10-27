import { Hono, type Context } from "hono";
import type { AppEnv } from "../server.ts";
import * as browse from "../services/browse.ts";
import { ServiceError } from "../services/errors.ts";
import { ctxOf, requireRepo } from "./access.ts";
import { paginate, pageParams, setPageLinks } from "./paginate.ts";

type C = Context<AppEnv>;

async function load(c: C) {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "read");
  if (ctxOf(c).features.mirrors) await ctxOf(c).mirrors.prepareForFetch(repo);
  return { repo, dataDir: ctxOf(c).dataDir };
}

/** Decoded path segments after `/repos/:owner/:repo/<kind>/`, so refs and paths may contain slashes. */
function restOf(c: C): string[] {
  const parts = new URL(c.req.url).pathname.split("/");
  const at = parts.indexOf("repos");
  try {
    return parts.slice(at + 4).map(decodeURIComponent);
  } catch {
    throw new ServiceError("invalid", "Malformed percent-encoding in path");
  }
}

export const browseRouter = new Hono<AppEnv>();

browseRouter.get("/repos/:owner/:repo/branches", async (c) => {
  const { repo, dataDir } = await load(c);
  return c.json(paginate(c, await browse.listBranches(dataDir, repo)));
});

browseRouter.get("/repos/:owner/:repo/tags", async (c) => {
  const { repo, dataDir } = await load(c);
  return c.json(paginate(c, await browse.listTags(dataDir, repo)));
});

browseRouter.get("/repos/:owner/:repo/commits", async (c) => {
  const { repo, dataDir } = await load(c);
  const { page, perPage } = pageParams(c);
  const result = await browse.listCommits(dataDir, repo, {
    ref: c.req.query("sha") || undefined,
    path: c.req.query("path") || undefined,
    page,
    perPage,
  });
  setPageLinks(c, page, perPage, result.hasNext);
  return c.json(result.commits);
});

browseRouter.get("/repos/:owner/:repo/commits/:sha", async (c) => {
  const { repo, dataDir } = await load(c);
  return c.json(await browse.getCommit(dataDir, repo, c.req.param("sha")));
});

browseRouter.get("/repos/:owner/:repo/tree/*", async (c) => {
  const { repo, dataDir } = await load(c);
  return c.json(await browse.getTree(dataDir, repo, restOf(c)));
});

browseRouter.get("/repos/:owner/:repo/paths/*", async (c) => {
  const { repo, dataDir } = await load(c);
  return c.json(await browse.getPaths(dataDir, repo, restOf(c)));
});

browseRouter.get("/repos/:owner/:repo/raw/*", async (c) => {
  const { repo, dataDir } = await load(c);
  const file = await browse.getRaw(dataDir, repo, restOf(c));
  const headers: Record<string, string> = {
    "Content-Type": file.contentType,
    "Content-Length": String(file.size),
    ETag: `"${file.sha}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };

  if (file.shouldDownload) {
    const filename = file.name.replace(/"/g, '\\"');
    headers["Content-Disposition"] = `attachment; filename="${filename}"`;
  }

  return new Response(file.body, { headers });
});

browseRouter.get("/repos/:owner/:repo/compare/*", async (c) => {
  const { repo, dataDir } = await load(c);
  const spec = restOf(c).join("/");
  const at = spec.indexOf("...");
  const [base, head] = at === -1 ? ["", ""] : [spec.slice(0, at), spec.slice(at + 3)];
  if (!base || !head) throw new ServiceError("invalid", "Use compare/<base>...<head>");
  return c.json(await browse.compare(dataDir, repo, base, head));
});
