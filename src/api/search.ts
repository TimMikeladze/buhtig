import { Hono } from "hono";
import type { AppEnv } from "../server.ts";
import { searchCode, searchIssues, searchOwners, parseQuery, searchRepos, type ParsedQuery } from "../services/search.ts";
import { ensureSearch, searchStats } from "../services/search-index.ts";
import { remoteSearch, remoteSearchStatus } from "../services/search-remote.ts";
import { repoJson } from "./repos.ts";
import { callerOf, ctxOf } from "./access.ts";
import { forbidden } from "./errors.ts";

export const searchRouter = new Hono<AppEnv>();

const parsedOf = (q: string | undefined): ParsedQuery => parseQuery((q ?? "").trim());

function repos(c: Parameters<typeof ctxOf>[0]) {
  const { db } = ctxOf(c);
  const user = callerOf(c);
  const parsed = parsedOf(c.req.query("q"));
  const items = searchRepos(db, user, parsed).map((r) => repoJson(db, r.repo, r.permission as "read" | "write" | "admin", user));
  return { total_count: items.length, items };
}

function issues(c: Parameters<typeof ctxOf>[0]) {
  const items = searchIssues(ctxOf(c).db, callerOf(c), parsedOf(c.req.query("q")));
  return { total_count: items.length, items };
}

function owners(c: Parameters<typeof ctxOf>[0]) {
  const items = searchOwners(ctxOf(c).db, parsedOf(c.req.query("q")));
  return { total_count: items.length, items };
}

searchRouter.get("/search/repositories", (c) => c.json(repos(c)));
searchRouter.get("/search/issues", (c) => c.json(issues(c)));
searchRouter.get("/search/users", (c) => c.json(owners(c)));
searchRouter.get("/search/owners", (c) => c.json(owners(c)));

searchRouter.get("/search/code", (c) => {
  const { db } = ctxOf(c);
  const items = searchCode(db, callerOf(c), parsedOf(c.req.query("q")));
  return c.json({ total_count: items.length, items });
});

/**
 * Universal search: local groups plus, when a GitHub remote exists and `src:` didn't say "here",
 * GitHub.com results in the same shapes with `source: "github"` and links back to github.com.
 */
searchRouter.get("/search", async (c) => {
  const { db } = ctxOf(c);
  const user = callerOf(c);
  const raw = (c.req.query("q") ?? "").trim();
  const parsed = parsedOf(raw);
  const kind = parsed.type && ["repo", "repository", "issue", "pull", "code", "user", "org"].includes(parsed.type) ? parsed.type : undefined;

  const local = {
    repositories:
      !parsed.type || parsed.type === "repo" || parsed.type === "repository"
        ? searchRepos(db, user, parsed).map((r) => ({ ...repoJson(db, r.repo, r.permission as "read" | "write" | "admin", user), source: "here" }))
        : [],
    issues: !parsed.type || parsed.type === "issue" || parsed.type === "pull" ? searchIssues(db, user, parsed) : [],
    code: !parsed.type || parsed.type === "code" ? searchCode(db, user, parsed) : [],
    users: !parsed.type || parsed.type === "user" || parsed.type === "org" ? searchOwners(db, parsed) : [],
  };

  let remote: Awaited<ReturnType<typeof remoteSearch>> | null = null;
  if (parsed.source !== "here" && user?.is_admin) {
    remote = await remoteSearch(db, raw, { ...parsed, type: kind }, true);
  }
  return c.json({
    q: raw,
    total_count: local.repositories.length + local.issues.length + local.code.length + local.users.length,
    ...local,
    remote: remote
      ? { ...remote, status: remoteSearchStatus() }
      : { available: false, status: remoteSearchStatus(), note: "sign in, or no GitHub remote is configured" },
  });
});

/** GitHub.com pass-through on its own, for the UI's remote-only mode. */
searchRouter.get("/search/remote", async (c) => {
  const user = callerOf(c);
  if (!user?.is_admin) throw forbidden("Admin access required to search with instance credentials");
  const { db } = ctxOf(c);
  const raw = (c.req.query("q") ?? "").trim();
  return c.json(await remoteSearch(db, raw, parsedOf(raw), true));
});

searchRouter.get("/admin/search/stats", (c) => {
  const user = callerOf(c);
  if (!user || !user.is_admin) throw forbidden("Admin access required");
  const { db } = ctxOf(c);
  ensureSearch(db);
  return c.json({ ...searchStats(db), remote: remoteSearchStatus() });
});
