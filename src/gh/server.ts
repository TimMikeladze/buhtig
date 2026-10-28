/** gh mode server: the buhtig UI answered live from api.github.com. See docs/gh-mode-spec.md. */

import { isIP } from "node:net";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { GhClient, GhError, type Query } from "./client.ts";
import * as m from "./map.ts";
import { contentTypeFor } from "../services/browse.ts";
import type { AppEnv, AppContext } from "../server.ts";
import { resolveWebAssets, webMiddleware, type WebAssets } from "../web/index.ts";

const HEX_SHA = /^[0-9a-f]{7,40}$/i;

export interface GhAppOptions {
  client: GhClient;
  web?: WebAssets;
  /** Listener origin, supplied by the server rather than inferred from request headers. */
  origin?: string;
}

type C = Context<AppEnv>;

// ---- helpers ----

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || host === "[::1]" || (isIP(host) === 4 && host.startsWith("127."));
}

function urlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function requestBoundary(origin: string): MiddlewareHandler<AppEnv> {
  const configured = new URL(origin);
  if (!["http:", "https:"].includes(configured.protocol) || configured.username || configured.password || configured.pathname !== "/" || configured.search || configured.hash) {
    throw new Error("gh mode requires an HTTP listener origin without credentials, path, query, or fragment");
  }
  const authorities = new Set([configured.host]);
  if (isLoopbackHost(configured.hostname) || configured.hostname === "0.0.0.0" || configured.hostname === "[::]") {
    const port = configured.port ? `:${configured.port}` : "";
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) authorities.add(`${host}${port}`);
  }

  return async (c, next) => {
    const url = new URL(c.req.url);
    const authority = (c.req.header("Host") ?? url.host).toLowerCase();
    if (!authorities.has(authority) || !authorities.has(url.host) || url.protocol !== configured.protocol) {
      return c.json(errorBody("forbidden", "Host is not a configured gh listener"), 403);
    }
    const requestOrigin = c.req.header("Origin");
    if (requestOrigin !== undefined && requestOrigin !== `${configured.protocol}//${authority}`) {
      return c.json(errorBody("forbidden", "Origin must match the gh listener"), 403);
    }
    const site = c.req.header("Sec-Fetch-Site");
    if (site !== undefined && site !== "same-origin" && site !== "none") {
      return c.json(errorBody("forbidden", "Cross-origin browser requests are not allowed in gh mode"), 403);
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const contentType = (c.req.header("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (contentType !== "application/json") {
        if (contentType || c.req.raw.body !== null) {
          return c.json(errorBody("unsupported_media_type", "gh mode mutations require application/json"), 415);
        }
        // The UI's close/delete actions omit a body and Content-Type; they still need browser provenance.
        if (requestOrigin === undefined && site !== "same-origin") {
          return c.json(errorBody("forbidden", "Bodyless mutations require a same-origin browser request or application/json"), 403);
        }
      }
    }
    await next();
  };
}

function fail(err: unknown): Response {
  if (err instanceof GhError) return Response.json(errorBody(err.code, err.message), { status: err.status });
  const message = err instanceof Error ? err.message : "Internal error";
  return Response.json(errorBody("internal", message), { status: 500 });
}

/** Decoded path segments after `/repos/:owner/:repo/<kind>/`, matching the local server's tree URLs. */
function restSegments(c: C): string[] {
  const parts = new URL(c.req.url).pathname.split("/");
  const at = parts.indexOf("repos");
  return parts.slice(at + 4).map(decodeURIComponent);
}

/** Forward a fixed set of query params (pagination and filters) to GitHub. */
function fwdQuery(c: C, keys: string[]): Query {
  const out: Query = {};
  for (const k of keys) {
    const v = c.req.query(k);
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

const LIST_KEYS = ["page", "per_page"];

function linkOf(link: string | null): Record<string, string> {
  return link ? { Link: link } : {};
}

interface GhRepoPayload {
  default_branch?: string | null;
  [k: string]: unknown;
}

function repo(client: GhClient, c: C) {
  const owner = c.req.param("owner");
  const name = c.req.param("repo");
  return {
    owner,
    name,
    base: `/repos/${owner}/${name}`,
    detail: () => client.cachedGet<GhRepoPayload>(`/repos/${owner}/${name}`) as unknown as Promise<Parameters<typeof m.mapRepo>[0]>,
  };
}

/** Branch and tag names, for splitting `<ref>/<path>` the way the local server does. */
async function refNames(client: GhClient, base: string): Promise<Set<string>> {
  const [branches, tags] = await Promise.all([
    client.cachedGet<{ name?: string }[]>(`${base}/branches`, { per_page: 100 }),
    client.cachedGet<{ name?: string }[]>(`${base}/tags`, { per_page: 100 }),
  ]);
  return new Set([...branches, ...tags].map((r) => r.name ?? "").filter(Boolean));
}

/** Resolves a branch, tag or sha to GitHub's head-commit payload for that ref. */
async function headCommit(client: GhClient, base: string, ref: string): Promise<m.GhCommitListItem> {
  const rows = await client.cachedGet<m.GhCommitListItem[]>(`${base}/commits`, { sha: ref, per_page: 1 });
  const head = rows?.[0];
  if (!head) throw new GhError(404, "not_found", `Ref not found: ${ref}`);
  return head;
}

/** Splits `<ref>/<path>` where the ref may contain slashes: the longest known branch/tag prefix wins, else the first segment as a sha. */
async function splitRefPath(client: GhClient, base: string, segments: string[]): Promise<{ ref: string; path: string }> {
  if (segments.length === 0 || segments[0] === "") throw new GhError(400, "invalid", "A ref is required");
  const known = await refNames(client, base);
  for (let i = segments.length; i >= 1; i--) {
    const name = segments.slice(0, i).join("/");
    if (known.has(name)) return { ref: name, path: segments.slice(i).join("/") };
  }
  const first = segments[0]!;
  if (!HEX_SHA.test(first)) throw new GhError(404, "not_found", `Ref not found: ${first}`);
  return { ref: first, path: segments.slice(1).join("/") };
}

function encodePath(path: string): string {
  return path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

async function body<T>(c: C): Promise<T> {
  return (await c.req.json()) as T;
}

// ---- app ----

export function createGhApp(opts: GhAppOptions): Hono<AppEnv> {
  const { client } = opts;
  const app = new Hono<AppEnv>();
  app.use("*", requestBoundary(opts.origin ?? "http://localhost"));

  // The UI middlewares read `ctx.web`; gh mode has no database or auth to put there.
  app.use("*", async (c, next) => {
    c.set("ctx", { web: opts.web } as unknown as AppContext);
    await next();
  });

  app.get("/healthz", (c) => c.json({ status: "ok", mode: "gh" }));
  app.get("/api/v1/healthz", (c) => c.json({ status: "ok", mode: "gh" }));

  // gh mode has no sign-in: the token is the session. The UI asks /api/v1/user, so /login is never used.
  app.get("/api/auth/get-session", (c) => c.json(null, 200));
  app.on(["GET", "POST"], "/api/auth/*", (c) => c.json(errorBody("not_found", "gh mode has no auth routes"), 404));

  const api = new Hono<AppEnv>();
  api.onError((err, c) => fail(err));

  // ---- users, orgs ----

  api.get("/user", async (c) => c.json(m.mapUser(await client.cachedGet("/user"))));

  api.get("/user/repos", async (c) => {
    const r = await client.json<unknown[]>("/user/repos", {
      query: { affiliation: "owner,collaborator,organization", sort: "full_name", ...fwdQuery(c, LIST_KEYS) },
    });
    return c.json(r.body.map((x) => m.mapRepo(x as never)), 200, linkOf(r.link));
  });

  api.get("/users/:name", async (c) => c.json(m.mapPublicUser(await client.cachedGet(`/users/${c.req.param("name")}`))));
  api.get("/users/:name/repos", async (c) => {
    const r = await client.json<unknown[]>(`/users/${c.req.param("name")}/repos`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(r.body.map((x) => m.mapRepo(x as never)), 200, linkOf(r.link));
  });

  api.get("/orgs", async (c) => {
    const r = await client.json<unknown[]>("/user/orgs", { query: fwdQuery(c, LIST_KEYS) });
    return c.json(r.body.map((x) => m.mapOrg(x as never)), 200, linkOf(r.link));
  });
  api.get("/orgs/:org", async (c) => c.json(m.mapOrg(await client.cachedGet(`/orgs/${c.req.param("org")}`))));
  api.get("/orgs/:org/repos", async (c) => {
    const r = await client.json<unknown[]>(`/orgs/${c.req.param("org")}/repos`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(r.body.map((x) => m.mapRepo(x as never)), 200, linkOf(r.link));
  });
  api.get("/orgs/:org/members", async (c) => {
    const r = await client.json<unknown[]>(`/orgs/${c.req.param("org")}/members`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(r.body.map((x) => m.mapOrgMember(x as never)), 200, linkOf(r.link));
  });

  // ---- repo ----

  api.get("/repos/:owner/:repo", async (c) => {
    const r = await repo(client, c);
    return c.json(m.mapRepo(await r.detail()));
  });

  api.get("/repos/:owner/:repo/branches", async (c) => {
    const r = await repo(client, c);
    const [detail, branches] = await Promise.all([r.detail(), client.json<{ name?: string; commit?: { sha?: string } }[]>(`${r.base}/branches`, { query: fwdQuery(c, LIST_KEYS) })]);
    return c.json(branches.body.map((b) => m.mapBranch(b, detail.default_branch ?? "")), 200, linkOf(branches.link));
  });

  api.get("/repos/:owner/:repo/tags", async (c) => {
    const r = await repo(client, c);
    const tags = await client.json<{ name?: string; commit?: { sha?: string } | null }[]>(`${r.base}/tags`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(tags.body.map(m.mapTag), 200, linkOf(tags.link));
  });

  api.get("/repos/:owner/:repo/commits", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<m.GhCommitListItem[]>(`${r.base}/commits`, {
      query: fwdQuery(c, ["sha", "path", ...LIST_KEYS]),
    });
    return c.json(res.body.map(m.mapCommit), 200, linkOf(res.link));
  });

  api.get("/repos/:owner/:repo/commits/:sha", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<m.GhCommitDetail>(`${r.base}/commits/${c.req.param("sha")}`);
    return c.json(m.mapCommitDetail(res.body));
  });

  api.get("/repos/:owner/:repo/tree/*", async (c) => {
    const r = await repo(client, c);
    const { ref, path } = await splitRefPath(client, r.base, restSegments(c));
    const head = await headCommit(client, r.base, ref);
    const base = { ref, commit: head.sha, path };
    const res = await client.json<unknown>(`${r.base}/contents${encodePath(path) ? "/" + encodePath(path) : ""}`, { query: { ref } });
    if (Array.isArray(res.body)) return c.json({ ...base, type: "tree", entries: res.body.map((e) => m.mapTreeEntry(e as never)) });
    const entry = m.mapTreeEntry(res.body as never);
    if (entry.type === "tree") return c.json({ ...base, type: "tree", entries: [] });
    return c.json({ ...base, type: entry.type, entry });
  });

  api.get("/repos/:owner/:repo/paths/*", async (c) => {
    const r = await repo(client, c);
    const { ref } = await splitRefPath(client, r.base, restSegments(c));
    const head = await headCommit(client, r.base, ref);
    const treeSha = head.commit?.tree?.sha;
    if (!treeSha) throw new GhError(404, "not_found", `No tree for ref: ${ref}`);
    const res = await client.json<{ truncated?: boolean; tree?: { path?: string; type?: string }[] }>(`${r.base}/git/trees/${treeSha}`, { query: { recursive: 1 } });
    const paths = (res.body.tree ?? []).filter((e) => e.type === "blob" || e.type === "commit").map((e) => e.path ?? "");
    return c.json({ ref, commit: head.sha, truncated: res.body.truncated ?? false, paths });
  });

  api.get("/repos/:owner/:repo/raw/*", async (c) => {
    const r = await repo(client, c);
    const { ref, path } = await splitRefPath(client, r.base, restSegments(c));
    if (path === "") throw new GhError(400, "invalid", "A file path is required");
    const file = await client.raw(`${r.base}/contents/${encodePath(path)}`, { ref });
    const name = path.slice(path.lastIndexOf("/") + 1);
    const contentType = contentTypeFor(name, file.bytes);
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(file.bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    if (contentType === "application/octet-stream") headers["Content-Disposition"] = `attachment; filename="${name.replace(/"/g, '\\"')}"`;
    return new Response(file.bytes, { headers });
  });

  api.get("/repos/:owner/:repo/compare/*", async (c) => {
    const r = await repo(client, c);
    const spec = restSegments(c).join("/");
    const at = spec.indexOf("...");
    const [base, head] = at === -1 ? ["", ""] : [spec.slice(0, at), spec.slice(at + 3)];
    if (!base || !head) throw new GhError(400, "invalid", "Use compare/<base>...<head>");
    const res = await client.json<{
      status?: string;
      ahead_by?: number;
      behind_by?: number;
      total_commits?: number;
      commits?: m.GhCommitListItem[];
      files?: m.GhDiffFile[] | null;
      base_commit?: m.GhCommitListItem;
      merge_base_commit?: m.GhCommitListItem | null;
    }>(`${r.base}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`);
    const x = res.body;
    const files = (x.files ?? []).map(m.mapFile);
    const status = x.status === "identical" || x.status === "ahead" || x.status === "behind" ? x.status : "diverged";
    return c.json({
      base,
      head,
      base_commit: x.base_commit?.sha ?? "",
      head_commit: (x.commits?.[0] ?? {})?.sha ?? "",
      merge_base_commit: x.merge_base_commit?.sha ?? null,
      status,
      ahead_by: x.ahead_by ?? 0,
      behind_by: x.behind_by ?? 0,
      total_commits: x.total_commits ?? x.ahead_by ?? 0,
      commits: (x.commits ?? []).map(m.mapCommit),
      stats: m.statsOf(files),
      files,
    });
  });

  // ---- issues ----

  const issueKeys = ["state", "labels", "assignee", "creator", "sort", "direction", ...LIST_KEYS];

  api.get("/repos/:owner/:repo/issues", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<unknown[]>(`${r.base}/issues`, { query: fwdQuery(c, issueKeys) });
    // GitHub's issue listings include pull requests; buhtig's do not.
    return c.json(res.body.filter((i) => !(i as { pull_request?: unknown }).pull_request).map((i) => m.mapIssue(i as never)), 200, linkOf(res.link));
  });

  api.post("/repos/:owner/:repo/issues", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues`, { method: "POST", body: await body(c) });
    return c.json(m.mapIssue(res.body), 201);
  });

  api.get("/repos/:owner/:repo/issues/:n", async (c) => {
    const r = await repo(client, c);
    return c.json(m.mapIssue(await client.cachedGet<never>(`${r.base}/issues/${c.req.param("n")}`)));
  });

  api.patch("/repos/:owner/:repo/issues/:n", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/${c.req.param("n")}`, { method: "PATCH", body: await body(c) });
    return c.json(m.mapIssue(res.body));
  });

  const setState = (state: "open" | "closed") => async (c: C) => {
    const r = repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/${c.req.param("n")}`, { method: "PATCH", body: { state } });
    return c.json(m.mapIssue(res.body));
  };
  api.post("/repos/:owner/:repo/issues/:n/close", setState("closed"));
  api.post("/repos/:owner/:repo/issues/:n/reopen", setState("open"));

  api.get("/repos/:owner/:repo/issues/:n/labels", async (c) => {
    const r = await repo(client, c);
    return c.json(m.mapIssue(await client.cachedGet<never>(`${r.base}/issues/${c.req.param("n")}`)).labels);
  });
  api.post("/repos/:owner/:repo/issues/:n/labels", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/issues/${c.req.param("n")}/labels`, { method: "POST", body: await body(c) });
    return c.json(res.body.map((x) => m.mapLabel(x as never)));
  });
  api.put("/repos/:owner/:repo/issues/:n/labels", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/issues/${c.req.param("n")}/labels`, { method: "PUT", body: await body(c) });
    return c.json(res.body.map((x) => m.mapLabel(x as never)));
  });
  api.delete("/repos/:owner/:repo/issues/:n/labels/:name", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/issues/${c.req.param("n")}/labels/${encodeURIComponent(c.req.param("name"))}`, { method: "DELETE" });
    return c.json(res.body.map((x) => m.mapLabel(x as never)));
  });

  api.post("/repos/:owner/:repo/issues/:n/assignees", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/${c.req.param("n")}/assignees`, { method: "POST", body: await body(c) });
    return c.json(m.mapIssue(res.body), 201);
  });
  api.delete("/repos/:owner/:repo/issues/:n/assignees", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/${c.req.param("n")}/assignees`, { method: "DELETE", body: await body(c) });
    return c.json(m.mapIssue(res.body));
  });

  const n = (c: C) => c.req.param("n");

  api.get("/repos/:owner/:repo/issues/:n/comments", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/issues/${n(c)}/comments`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(res.body.map((x) => m.mapComment(x, Number(n(c)))), 200, linkOf(res.link));
  });
  api.post("/repos/:owner/:repo/issues/:n/comments", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/${n(c)}/comments`, { method: "POST", body: await body(c) });
    return c.json(m.mapComment(res.body, Number(n(c))), 201);
  });
  api.patch("/repos/:owner/:repo/issues/:n/comments/:id", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/comments/${c.req.param("id")}`, { method: "PATCH", body: await body(c) });
    return c.json(m.mapComment(res.body, Number(n(c))));
  });
  api.delete("/repos/:owner/:repo/issues/:n/comments/:id", async (c) => {
    const r = await repo(client, c);
    await client.json(`${r.base}/issues/comments/${c.req.param("id")}`, { method: "DELETE" });
    return c.body(null, 204);
  });

  // ---- labels (repo level) ----

  api.get("/repos/:owner/:repo/labels", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/labels`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(res.body.map((x) => {
      const l = x as { id?: number; name?: string; color?: string; description?: string | null };
      return { id: l.id ?? 0, name: l.name ?? "", color: l.color ?? "ededed", description: l.description ?? "", created_at: "" };
    }), 200, linkOf(res.link));
  });
  api.post("/repos/:owner/:repo/labels", async (c) => {
    const r = await repo(client, c);
    return c.json(await client.json(`${r.base}/labels`, { method: "POST", body: await body(c) }), 201);
  });
  api.get("/repos/:owner/:repo/labels/:name", async (c) => {
    const r = await repo(client, c);
    return c.json(await client.json(`${r.base}/labels/${encodeURIComponent(c.req.param("name"))}`));
  });
  api.patch("/repos/:owner/:repo/labels/:name", async (c) => {
    const r = await repo(client, c);
    return c.json(await client.json(`${r.base}/labels/${encodeURIComponent(c.req.param("name"))}`, { method: "PATCH", body: await body(c) }));
  });
  api.delete("/repos/:owner/:repo/labels/:name", async (c) => {
    const r = await repo(client, c);
    await client.json(`${r.base}/labels/${encodeURIComponent(c.req.param("name"))}`, { method: "DELETE" });
    return c.body(null, 204);
  });

  // ---- pulls ----

  api.get("/repos/:owner/:repo/pulls", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/pulls`, { query: fwdQuery(c, ["state", "head", "base", "sort", "direction", ...LIST_KEYS]) });
    return c.json(res.body.map((x) => m.mapPull(x as never)), 200, linkOf(res.link));
  });

  api.post("/repos/:owner/:repo/pulls", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/pulls`, { method: "POST", body: await body(c) });
    return c.json(m.mapPull(res.body), 201);
  });

  api.get("/repos/:owner/:repo/pulls/:n", async (c) => {
    const r = await repo(client, c);
    const [pull, reviews] = await Promise.all([
      client.json<never>(`${r.base}/pulls/${n(c)}`),
      client.json<never[]>(`${r.base}/pulls/${n(c)}/reviews`).catch(() => ({ body: [], link: null })),
    ]);
    const approvals = reviews.body.filter((rv) => (rv as { state?: string }).state === "APPROVED").length;
    const changes = reviews.body.filter((rv) => (rv as { state?: string }).state === "CHANGES_REQUESTED").length;
    return c.json(m.mapPull(pull.body, { approvals, changes_requested: changes }));
  });

  api.patch("/repos/:owner/:repo/pulls/:n", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/pulls/${n(c)}`, { method: "PATCH", body: await body(c) });
    return c.json(m.mapPull(res.body));
  });
  api.post("/repos/:owner/:repo/pulls/:n/close", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/pulls/${n(c)}`, { method: "PATCH", body: { state: "closed" } });
    return c.json(m.mapPull(res.body));
  });
  api.post("/repos/:owner/:repo/pulls/:n/reopen", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/pulls/${n(c)}`, { method: "PATCH", body: { state: "open" } });
    return c.json(m.mapPull(res.body));
  });

  api.get("/repos/:owner/:repo/pulls/:n/files", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<m.GhDiffFile[]>(`${r.base}/pulls/${n(c)}/files`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(res.body.map(m.mapFile), 200, linkOf(res.link));
  });

  api.get("/repos/:owner/:repo/pulls/:n/commits", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<m.GhCommitListItem[]>(`${r.base}/pulls/${n(c)}/commits`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(res.body.map(m.mapCommit), 200, linkOf(res.link));
  });

  api.get("/repos/:owner/:repo/pulls/:n/reviews", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/pulls/${n(c)}/reviews`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(res.body.map((x) => m.mapReview(x, Number(n(c)))), 200, linkOf(res.link));
  });
  api.post("/repos/:owner/:repo/pulls/:n/reviews", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/pulls/${n(c)}/reviews`, { method: "POST", body: await body(c) });
    return c.json(m.mapReview(res.body, Number(n(c))), 201);
  });

  api.get("/repos/:owner/:repo/pulls/:n/comments", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never[]>(`${r.base}/issues/${n(c)}/comments`, { query: fwdQuery(c, LIST_KEYS) });
    return c.json(res.body.map((x) => m.mapComment(x, Number(n(c)))), 200, linkOf(res.link));
  });
  api.post("/repos/:owner/:repo/pulls/:n/comments", async (c) => {
    const r = await repo(client, c);
    const res = await client.json<never>(`${r.base}/issues/${n(c)}/comments`, { method: "POST", body: await body(c) });
    return c.json(m.mapComment(res.body, Number(n(c))), 201);
  });

  api.get("/repos/:owner/:repo/pulls/:n/merge", async (c) => {
    const r = await repo(client, c);
    const pull = await client.json<never>(`${r.base}/pulls/${n(c)}`);
    if (!(pull.body as { merged?: boolean }).merged) return c.json(errorBody("not_found", "Pull request has not been merged"), 404);
    return c.body(null, 204);
  });

  const merge = async (c: C) => {
    const r = repo(client, c);
    const input = (await body<{ merge_method?: string; commit_title?: string; commit_message?: string; sha?: string }>(c)) ?? {};
    const { merge_method, ...rest } = input;
    const res = await client.json<{ merged?: boolean; sha?: string; message?: string }>(`${r.base}/pulls/${n(c)}/merge`, {
      method: "PUT",
      body: { ...rest, merge_method: merge_method ?? "merge" },
    });
    return c.json({ merged: true, sha: res.body.sha ?? "", method: (merge_method ?? "merge") as "merge" | "squash" | "rebase", message: res.body.message ?? "merged" });
  };
  api.put("/repos/:owner/:repo/pulls/:n/merge", merge);
  api.post("/repos/:owner/:repo/pulls/:n/merge", merge);

  // Everything the proxy does not answer (admin, teams, tokens, settings, hooks, actions, mirrors…) is a 404,
  // the same shape the UI already renders.
  api.all("*", (c) => c.json(errorBody("not_found", `gh mode does not proxy ${c.req.method} ${new URL(c.req.url).pathname}`), 404));

  app.route("/api/v1", api);
  app.use("*", webMiddleware());
  app.notFound((c) => c.json(errorBody("not_found", "Not found"), 404));
  app.onError((err) => fail(err));
  return app;
}

export interface GhServerOptions {
  port?: number;
  host?: string;
  token: string;
  /** Only for tests: point the client at a fake upstream. */
  api?: string;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
}

/** Starts gh mode: validates the token, then serves the UI and the proxied API. */
export async function startGhServer(opts: GhServerOptions): Promise<{ url: string; port: number; login: string; stop: () => Promise<void> }> {
  // gh mode has no authentication of its own: whoever can reach it is your GitHub token. Loopback only, unless overridden.
  const host = (opts.host ?? "127.0.0.1").replace(/^\[(.*)\]$/, "$1");
  const loopback = isLoopbackHost(host);
  if (!loopback && Bun.env.BUHTIG_UNSAFE_GH_REMOTE !== "1") {
    throw new Error(
      `gh mode will not bind ${host}: it is an unauthenticated proxy to your GitHub token. Keep it on loopback, or set BUHTIG_UNSAFE_GH_REMOTE=1 if everyone who can reach that address is you.`,
    );
  }
  if (!loopback) {
    console.warn("buhtig gh: BUHTIG_UNSAFE_GH_REMOTE is set — anyone who can reach this address can act as your GitHub account.");
  }
  const client = new GhClient(opts.token, opts.api, opts.fetcher);
  // Fail fast (and say who you are) before opening the port.
  const who = await client.json<{ login?: string }>("/user");
  const web = await resolveWebAssets();

  const wanted = opts.port ?? (Number(Bun.env.PORT) || 7070);
  let lastErr: unknown;
  for (let port = wanted; port <= 65535 && port < wanted + 20; port++) {
    try {
      let app: Hono<AppEnv>;
      const server = Bun.serve({ hostname: host, port, idleTimeout: 120, fetch: (request) => app.fetch(request) });
      const boundPort = server.port!;
      app = createGhApp({ client, web, origin: `http://${urlHost(host)}:${boundPort}` });
      const url = `http://${urlHost(host === "0.0.0.0" ? "127.0.0.1" : host)}:${boundPort}`;
      return {
        url,
        port: boundPort,
        login: who.body.login ?? "",
        stop: async () => {
          server.stop(true);
        },
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
