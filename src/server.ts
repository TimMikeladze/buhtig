import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { browseRouter } from "./api/browse.ts";
import { handleError } from "./api/errors.ts";
import { gitRouter } from "./api/git.ts";
import { internalRouter } from "./api/internal.ts";
import { issuesRouter } from "./api/issues.ts";
import { milestonesRouter } from "./api/milestones.ts";
import { projectsRouter } from "./api/projects.ts";
import { codeownersRouter } from "./api/codeowners.ts";
import { releasesRouter } from "./api/releases.ts";
import { searchRouter } from "./api/search.ts";
import { statusesRouter } from "./api/statuses.ts";
import { orgsRouter } from "./api/orgs.ts";
import { webhooksRouter } from "./api/webhooks.ts";
import { protectionsRouter } from "./api/protections.ts";
import { pullsRouter } from "./api/pulls.ts";
import { mirrorsRouter } from "./api/mirrors.ts";
import { reposRouter } from "./api/repos.ts";
import { teamsRouter } from "./api/teams.ts";
import { usersRouter } from "./api/users.ts";
import { invitationsRouter } from "./api/invitations.ts";
import { rateLimit } from "./api/ratelimit.ts";
import { limitRequestBody } from "./api/body-limit.ts";
import { protectIdentityRoutes } from "./auth/routes.ts";
import { actionsRouter } from "./api/actions.ts";
import { runnersRouter } from "./api/runners.ts";
import { actionsCacheRouter, actionsResultsRouter } from "./api/actions-results.ts";
import { authConfigFromEnv, type Auth } from "./auth/better-auth.ts";
import type { GithubAuthConfig } from "./auth/github.ts";
import { authenticate, type AuthInfo } from "./auth/middleware.ts";
import { csrfCheck } from "./auth/csrf.ts";
import { featuresFromEnv, publicUrlOf, validatePublicUrl, type Features } from "./config.ts";
import { openData } from "./db/index.ts";
import { requestLog } from "./log.ts";
import { VERSION } from "./version.ts";
import { checkGit } from "./git/exec.ts";
import { MirrorCache, MirrorScheduler } from "./services/mirrors.ts";
import { RunRecorder } from "./services/runs.ts";
import { LeaseSweeper } from "./services/runners.ts";
import { allowDevelopmentSecretKey, validateSecretKeyConfiguration } from "./services/secrets.ts";
import { StorageSweeper } from "./services/artifacts.ts";
import { WebhookDispatcher, type DispatcherOptions } from "./services/webhooks.ts";
import { ensureSearch, queueCodeIndex, reindexAll, stopCodeIndex } from "./services/search-index.ts";
import { onPush } from "./services/pushes.ts";
import { resolveWebAssets, webMiddleware, type WebAssets } from "./web/index.ts";

/** Shared, HTTP-free state handed to routers and services. */
export interface AppContext {
  db: Database;
  /** Better Auth: users, passwords, sessions, roles, orgs and teams. */
  auth: Auth;
  /** Believe `X-Forwarded-For` (set by BUHTIG_TRUST_PROXY=1). */
  trustProxy?: boolean;
  /** False turns off both rate limiters (tests). */
  rateLimit?: boolean;
  dataDir: string;
  /** Per-process secret the pre-receive hook presents when it calls back into the server. */
  internalSecret: string;
  /** Base URL of the running server; set once it is listening. */
  url: string;
  /** Explicit origin advertised to runners; url stays the local hook callback. */
  publicUrl?: string;
  /** Turns domain events into signed webhook deliveries. */
  webhooks: WebhookDispatcher;
  /** Pull-through cache: freshens a `proxy` mirror on the first request of a clone or fetch. */
  mirrors: MirrorCache;
  /** Background loop that refetches mirrors on their interval. */
  mirrorScheduler: MirrorScheduler;
  /** Turns pushes and pull requests into queued workflow runs. */
  runs: RunRecorder;
  /** Puts a job whose runner stopped answering back on the queue. */
  leases: LeaseSweeper;
  /** Drops expired artifacts and idle caches. */
  storage: StorageSweeper;
  /** Stable id of this instance, published at /.well-known/buhtig. */
  nodeId: string;
  /** Replication and federation switches (BUHTIG_MIRRORS, BUHTIG_FEDERATION). */
  features: Features;
  /** Sign in with GitHub, when the operator configured it; null leaves the login screen password-only. */
  github: GithubAuthConfig | null;
  /** The built UI; absent or empty when it isn't built. */
  web?: WebAssets;
  /** Demo mode: page loads without a session are signed in as the demo user. */
  demo?: boolean;
  /** Requests wait for this before they are answered (demo mode: until the sample data is seeded). */
  ready?: Promise<unknown>;
}

export type AppEnv = {
  Variables: {
    ctx: AppContext;
    auth: AuthInfo | null;
    /** Set when a git request authenticated with an Actions job token instead of a user credential. */
    jobToken?: { jobId: number; repoId: number } | null;
  };
};

export function createApp(ctx: AppContext): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", requestLog());
  app.use("*", async (c, next) => {
    if (ctx.ready) await ctx.ready;
    c.set("ctx", ctx);
    await next();
  });
  app.use("*", limitRequestBody());

  const health = (c: { json: (v: unknown) => Response }) => c.json({ status: "ok", version: VERSION });
  app.get("/healthz", health);
  app.get("/api/v1/healthz", health);

  app.get("/.well-known/buhtig", (c) => {
    // An instance with federation off tells peers nothing about itself.
    if (!ctx.features.federation) return c.json({ error: { code: "not_found", message: "Federation is disabled on this server" } }, 404);
    const url = publicUrlOf(ctx);
    return c.json({
      node: ctx.nodeId,
      name: Bun.env.BUHTIG_NODE_NAME ?? new URL(url || "http://localhost").host,
      version: VERSION,
      api: `${url}/api/v1`,
      git: url,
      // Another instance can list /api/v1/federation/repos and mirror what it finds.
      federation: ctx.features.mirrors ? { repos: `${url}/api/v1/federation/repos` } : false,
    });
  });

  if (ctx.features.actions) {
    // These three speak to a runner, not to a user: their credential is a runner or job token, so
    // they sit outside the /api/v1 sub-app and its user authenticator.
    app.route("/api/v1/runners", runnersRouter);
    app.route("/api/v1/actions-results", actionsResultsRouter);
    app.route("/api/v1/actions-cache", actionsCacheRouter);
  }
  app.route("/", gitRouter);
  app.route("/internal", internalRouter);

  // Profile, session and account flows stay here; repository-aware lifecycle writes use /api/v1.
  app.use("/api/auth/*", protectIdentityRoutes);
  app.on(["GET", "POST"], "/api/auth/*", (c) => ctx.auth.handler(c.req.raw));

  const api = new Hono<AppEnv>();
  api.use("*", authenticate());
  api.use("*", csrfCheck());
  api.use("*", rateLimit());
  api.route("/", usersRouter);
  api.route("/", invitationsRouter);
  api.route("/", orgsRouter);
  api.route("/", teamsRouter);
  api.route("/", reposRouter);
  api.route("/", mirrorsRouter);

  api.route("/", browseRouter);
  api.route("/", issuesRouter);
  api.route("/", milestonesRouter);
  api.route("/", projectsRouter);
  api.route("/", releasesRouter);
  api.route("/", searchRouter);
  api.route("/", statusesRouter);
  api.route("/", codeownersRouter);
  api.route("/", pullsRouter);
  api.route("/", protectionsRouter);
  if (ctx.features.actions) api.route("/", actionsRouter);
  api.route("/", webhooksRouter);
  app.route("/api/v1", api);

  app.use("*", webMiddleware());

  app.notFound((c) => c.json({ error: { code: "not_found", message: "Not found" } }, 404));
  app.onError(handleError);
  return app;
}

export interface StartOptions {
  /** 0 picks any free port (tests). */
  port: number;
  dataDir: string;
  host?: string;
  /** Overrides BUHTIG_PUBLIC_URL; must be an HTTP or HTTPS origin. */
  publicUrl?: string;
  /** When false and the port is busy, try the next ports. Default true. */
  portExplicit?: boolean;
  /** Webhook delivery timeout and retry schedule (tests shorten them). */
  webhooks?: Partial<DispatcherOptions>;
  /** Demo mode: page loads are signed in as the demo user. Only ever with host 127.0.0.1. */
  demo?: boolean;
  /** Dev mode: Better Auth trusts any request origin, so Vite on another port works. */
  dev?: boolean;
  /** False turns off the rate limiters; tests would otherwise trip the sign-in limit on their own traffic. */
  rateLimit?: boolean;
  /** The UI files to serve; by default the embedded ones, else web/dist. Tests pass a fixture. */
  web?: WebAssets;
  /** Hold every request until this settles: the port opens before the demo is seeded. */
  ready?: Promise<unknown>;
  /** False leaves mirrors to be synced by hand (tests). */
  mirrorScheduler?: boolean;
  /** Overrides the BUHTIG_MIRRORS / BUHTIG_FEDERATION switches (tests). */
  features?: Partial<Features>;
  /** Overrides the BUHTIG_GITHUB_* provider config (tests). */
  github?: GithubAuthConfig | null;
}

export interface RunningServer {
  url: string;
  port: number;
  ctx: AppContext;
  stop(): Promise<void>;
}

const MAX_PORT_TRIES = 20;
/** Pushes arrive as request bodies; git packs can be large. */
const MAX_BODY_BYTES = 4 * 1024 * 1024 * 1024;

function listen(app: Hono<AppEnv>, host: string, port: number, explicit: boolean): Bun.Server<undefined> {
  const tries = explicit || port === 0 ? 1 : MAX_PORT_TRIES;
  let lastErr: unknown;
  for (let i = 0; i < tries && port + i <= 65535; i++) {
    try {
      return Bun.serve({ hostname: host, port: port + i, idleTimeout: 120, maxRequestBodySize: MAX_BODY_BYTES, fetch: app.fetch });
    } catch (err) {
      lastErr = err;
      if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
    }
  }
  if ((lastErr as { code?: string })?.code === "EADDRINUSE") {
    throw new Error(explicit ? `port ${port} is already in use` : `no free port in ${port}-${port + tries - 1}`);
  }
  throw lastErr;
}

/** This instance's id: created once per data dir, so a peer that mirrors from it sees a stable identity. */
function nodeId(db: Database): string {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("node_id");
  if (row) return row.value;
  const id = crypto.randomUUID();
  db.query("INSERT INTO settings (key, value) VALUES (?, ?)").run("node_id", id);
  return id;
}

/** Opens the data dir and database, checks git, and starts listening. */
export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const publicUrl = validatePublicUrl(opts.publicUrl ?? Bun.env.BUHTIG_PUBLIC_URL);
  const features = { ...featuresFromEnv(), ...opts.features };
  if ((features.actions || features.mirrors) && !opts.dev && !opts.demo) validateSecretKeyConfiguration();
  await checkGit();
  const web = opts.web ?? (await resolveWebAssets());
  mkdirSync(join(opts.dataDir, "repos"), { recursive: true });
  const authCfg = authConfigFromEnv({ dev: opts.dev || opts.demo || undefined, rateLimit: opts.rateLimit, github: opts.github });
  const { db, auth } = await openData(join(opts.dataDir, "buhtig.db"), authCfg);
  if (authCfg.dev) allowDevelopmentSecretKey(db);
  const ctx: AppContext = {
    db,
    auth,
    trustProxy: authCfg.trustProxy,
    rateLimit: opts.rateLimit,
    dataDir: opts.dataDir,
    internalSecret: crypto.randomUUID() + crypto.randomUUID(),
    url: "",
    publicUrl,
    webhooks: undefined as unknown as WebhookDispatcher,
    mirrors: undefined as unknown as MirrorCache,
    mirrorScheduler: undefined as unknown as MirrorScheduler,
    runs: undefined as unknown as RunRecorder,
    leases: undefined as unknown as LeaseSweeper,
    storage: undefined as unknown as StorageSweeper,
    nodeId: nodeId(db),
    features,
    github: authCfg.github ?? null,
    web,
    demo: opts.demo,
    ready: opts.ready,
  };
  ctx.webhooks = new WebhookDispatcher(ctx, opts.webhooks);
  ctx.mirrors = new MirrorCache(db, opts.dataDir);
  ctx.mirrorScheduler = new MirrorScheduler(db, opts.dataDir);
  ctx.runs = new RunRecorder(ctx);
  ctx.leases = new LeaseSweeper(db);
  ctx.storage = new StorageSweeper(db, undefined, opts.dataDir);
  const host = opts.host ?? "127.0.0.1";
  let server: Bun.Server<undefined>;
  try {
    server = listen(createApp(ctx), host, opts.port, opts.portExplicit ?? true);
  } catch (err) {
    db.close();
    throw err;
  }
  ctx.webhooks.start();
  // Universal search: build the FTS index if the schema is new, and follow default-branch pushes.
  const reindex = ensureSearch(db) ? reindexAll(db, opts.dataDir).catch((err) => console.error("search reindex failed:", err)) : Promise.resolve();
  const unsubscribeSearchPush = onPush((c, event) => {
    if (c.db !== db) return;
    const defaultRef = `refs/heads/${event.repo.default_branch}`;
    if (event.updates.some((u) => u.ref === defaultRef && u.new)) queueCodeIndex(c.db, c.dataDir, event.repo);
  });
  if (ctx.features.actions) {
    ctx.runs.start();
    ctx.leases.start();
    ctx.storage.start();
  }
  if (ctx.features.mirrors && opts.mirrorScheduler !== false) ctx.mirrorScheduler.start();
  const port = server.port as number;
  const urlHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  ctx.url = `http://${urlHost}:${port}`;
  return {
    url: ctx.url,
    port,
    ctx,
    async stop() {
      unsubscribeSearchPush();
      await server.stop(true);
      ctx.mirrorScheduler.stop();
      await ctx.runs.stop();
      ctx.leases.stop();
      await ctx.storage.stop();
      await ctx.webhooks.stop();
      await stopCodeIndex(db);
      await reindex;
      db.close();
    },
  };
}
