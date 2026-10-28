import { Hono, type MiddlewareHandler } from "hono";
import { authenticate } from "../auth/middleware.ts";
import { ensurePreReceiveHook } from "../git/hooks.ts";
import { advertiseRefs, isGitService, runRpc, type GitService } from "../git/http.ts";
import { atLeast } from "../perm.ts";
import type { AppContext, AppEnv } from "../server.ts";
import { isMirror } from "../services/mirrors.ts";
import { getRepo, permissionFor, repoDir, type Repo } from "../services/repos.ts";
import { recordPush } from "../services/pushes.ts";
import { JOB_TOKEN_PREFIX, jobByToken } from "../services/runners.ts";
import { getRun } from "../services/runs.ts";
import { callerOf, ctxOf } from "./access.ts";
import { ApiError, forbidden, notFound, unauthorized } from "./errors.ts";

const CHALLENGE = 'Basic realm="buhtig"';
const userAuth = authenticate({ allowPassword: true, challenge: CHALLENGE });

/**
 * An Actions job token is a git credential too, so `actions/checkout` and the runner's own clone
 * work against this server the way they do against GitHub (`x-access-token:<token>`). It is read
 * only, and only for the repo whose run it belongs to; anything else falls through to the ordinary
 * user authenticator.
 */
const gitAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const secret = credentialSecret(c.req.header("authorization"));
  const job = secret?.startsWith(JOB_TOKEN_PREFIX) ? jobByToken(ctxOf(c).db, secret) : null;
  const run = job ? getRun(ctxOf(c).db, job.run_id) : null;
  if (job && run && job.status === "in_progress") {
    c.set("jobToken", { jobId: job.id, repoId: run.repo_id });
    c.set("auth", null);
    return next();
  }
  if (secret?.startsWith(JOB_TOKEN_PREFIX)) throw unauthorized("Invalid or expired job token", CHALLENGE);
  return userAuth(c, next);
};

/** The password half of basic auth, or the bearer value: where a token lives in a git request. */
function credentialSecret(header: string | undefined): string | null {
  if (!header) return null;
  const space = header.indexOf(" ");
  const scheme = (space < 0 ? header : header.slice(0, space)).toLowerCase();
  const value = space < 0 ? "" : header.slice(space + 1).trim();
  if (!value) return null;
  if (scheme === "bearer") return value;
  if (scheme !== "basic") return null;
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    return colon < 0 ? null : decoded.slice(colon + 1) || null;
  } catch {
    return null;
  }
}

export const gitRouter = new Hono<AppEnv>();

const REPO_PARAM = ":repo{[^/]+\\.git}";

/** Env every git child of the server gets: where the pre-receive hook calls back and the secret it presents. */
export function hookEnv(ctx: AppContext, repo: Repo, pusher: string | null): Record<string, string> {
  return {
    BUHTIG_URL: ctx.url,
    BUHTIG_INTERNAL_SECRET: ctx.internalSecret,
    BUHTIG_REPO_ID: String(repo.id),
    BUHTIG_REPO: `${repo.owner}/${repo.name}`,
    BUHTIG_PUSHER: pusher ?? "",
  };
}

/**
 * Loads the repo and checks the caller's permission through perm.ts.
 * Anonymous callers who lack access get a Basic challenge (so git asks for credentials and nothing leaks
 * about which repos exist); signed-in callers who can't read get 404, and readers who can't write get 403.
 */
function authorizeGit(c: Parameters<typeof callerOf>[0], owner: string, repoParam: string, service: GitService): Repo {
  const { db } = ctxOf(c);
  const user = callerOf(c);
  const name = repoParam.slice(0, -".git".length);
  const repo = getRepo(db, owner, name);
  const job = c.get("jobToken");
  if (job) {
    if (!repo || repo.id !== job.repoId) throw notFound("Repository not found");
    if (service === "git-receive-pack") throw forbidden("An Actions job token is read-only");
    return repo;
  }
  const permission = repo ? permissionFor(db, user, repo) : "none";
  const need = service === "git-receive-pack" ? "write" : "read";
    if (repo && atLeast(permission, need)) {
      // A mirror's refs belong to its upstream: delete the mirror to make the repo writable.
      if (service === "git-receive-pack" && isMirror(db, repo.id)) {
        throw forbidden("This repository is a mirror and is read-only; remove the mirror to push to it");
      }
      // An archived repo is read-only too.
      if (service === "git-receive-pack" && repo.archived === 1) {
        throw forbidden("This repository is archived and read-only");
      }
      return repo;
    }
  if (!user) throw unauthorized(undefined, CHALLENGE);
  if (!repo || permission === "none") throw notFound("Repository not found");
  throw forbidden(`${need} access required`);
}

const NO_CACHE = { "Cache-Control": "no-cache, max-age=0, must-revalidate", Pragma: "no-cache", Expires: "Fri, 01 Jan 1980 00:00:00 GMT" };

gitRouter.get(`/:owner/${REPO_PARAM}/info/refs`, gitAuth, async (c) => {
  const service = c.req.query("service");
  if (!isGitService(service)) throw new ApiError(403, "forbidden", "The dumb HTTP protocol is not supported; use a git client with smart HTTP");
  const repo = authorizeGit(c, c.req.param("owner"), c.req.param("repo"), service);
  const ctx = ctxOf(c);
  if (service === "git-receive-pack") await ensurePreReceiveHook(repoDir(ctx.dataDir, repo));
  // The first request of every clone and fetch: a mirror catches up with its upstream and backfills blobs here.
  // Mirroring off: existing mirrors are served as they are, never refreshed from upstream.
  else if (ctx.features.mirrors) await ctx.mirrors.prepareForFetch(repo);
  const body = await advertiseRefs(service, repoDir(ctx.dataDir, repo), c.req.header("git-protocol") ?? null, hookEnv(ctx, repo, callerOf(c)?.username ?? null));
  return new Response(body, { headers: { "Content-Type": `application/x-${service}-advertisement`, ...NO_CACHE } });
});

for (const service of ["git-upload-pack", "git-receive-pack"] as const) {
  gitRouter.post(`/:owner/${REPO_PARAM}/${service}`, gitAuth, async (c) => {
    const repo = authorizeGit(c, c.req.param("owner"), c.req.param("repo"), service);
    if (c.req.header("content-type") !== `application/x-${service}-request`) {
      throw new ApiError(400, "unsupported_media_type", `Content-Type must be application/x-${service}-request`);
    }
    const encoding = (c.req.header("content-encoding") ?? "identity").toLowerCase();
    if (encoding !== "gzip" && encoding !== "x-gzip" && encoding !== "identity") {
      throw new ApiError(400, "unsupported_encoding", `Content-Encoding ${encoding} is not supported`);
    }
    const ctx = ctxOf(c);
    const pusher = callerOf(c);
    if (service === "git-receive-pack") await ensurePreReceiveHook(repoDir(ctx.dataDir, repo));
    const stream = runRpc({
      service,
      repoDir: repoDir(ctx.dataDir, repo),
      body: c.req.raw.body,
      gzip: encoding !== "identity",
      protocolHeader: c.req.header("git-protocol") ?? null,
      env: hookEnv(ctx, repo, pusher?.username ?? null),
      onPush: async (updates) => {
        if (pusher) await recordPush(ctx, { repo, pusher, updates });
      },
    });
    return new Response(stream, { headers: { "Content-Type": `application/x-${service}-result`, ...NO_CACHE } });
  });
}
