import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { browseRouter } from "./api/browse.ts";
import { handleError } from "./api/errors.ts";
import { gitRouter } from "./api/git.ts";
import { internalRouter } from "./api/internal.ts";
import { issuesRouter } from "./api/issues.ts";
import { orgsRouter } from "./api/orgs.ts";
import { webhooksRouter } from "./api/webhooks.ts";
import { protectionsRouter } from "./api/protections.ts";
import { pullsRouter } from "./api/pulls.ts";
import { reposRouter } from "./api/repos.ts";
import { teamsRouter } from "./api/teams.ts";
import { usersRouter } from "./api/users.ts";
import { sessionRouter, sessionUnauthRouter } from "./api/session.ts";
import { authenticate, type AuthInfo } from "./auth/middleware.ts";
import { csrfCheck } from "./auth/csrf.ts";
import { openDb } from "./db/index.ts";
import { checkGit } from "./git/exec.ts";
import { WebhookDispatcher, type DispatcherOptions } from "./services/webhooks.ts";
import { resolveWebAssets, webMiddleware, type WebAssets } from "./web/index.ts";

/** Shared, HTTP-free state handed to routers and services. */
export interface AppContext {
  db: Database;
  dataDir: string;
  /** Per-process secret the pre-receive hook presents when it calls back into the server. */
  internalSecret: string;
  /** Base URL of the running server; set once it is listening. */
  url: string;
  /** Turns domain events into signed webhook deliveries. */
  webhooks: WebhookDispatcher;
  /** The built UI; absent or empty when it isn't built. */
  web?: WebAssets;
  /** Demo mode: page loads without a session are signed in as the demo user. */
  demo?: boolean;
  /** Requests wait for this before they are answered (demo mode: until the sample data is seeded). */
  ready?: Promise<unknown>;
}

export type AppEnv = { Variables: { ctx: AppContext; auth: AuthInfo | null } };

export function createApp(ctx: AppContext): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (ctx.ready) await ctx.ready;
    c.set("ctx", ctx);
    await next();
  });

  const health = (c: { json: (v: unknown) => Response }) => c.json({ status: "ok" });
  app.get("/healthz", health);
  app.get("/api/v1/healthz", health);

  app.route("/", gitRouter);
  app.route("/internal", internalRouter);

  const api = new Hono<AppEnv>();
  api.route("/", sessionUnauthRouter);
  api.use("*", authenticate());
  api.use("*", csrfCheck());
  api.route("/", sessionRouter);
  api.route("/", usersRouter);
  api.route("/", orgsRouter);
  api.route("/", teamsRouter);
  api.route("/", reposRouter);
  api.route("/", browseRouter);
  api.route("/", issuesRouter);
  api.route("/", pullsRouter);
  api.route("/", protectionsRouter);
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
  /** When false and the port is busy, try the next ports. Default true. */
  portExplicit?: boolean;
  /** Webhook delivery timeout and retry schedule (tests shorten them). */
  webhooks?: Partial<DispatcherOptions>;
  /** Demo mode: page loads are signed in as the demo user. Only ever with host 127.0.0.1. */
  demo?: boolean;
  /** The UI files to serve; by default the embedded ones, else web/dist. Tests pass a fixture. */
  web?: WebAssets;
  /** Hold every request until this settles: the port opens before the demo is seeded. */
  ready?: Promise<unknown>;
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

/** Opens the data dir and database, checks git, and starts listening. */
export async function startServer(opts: StartOptions): Promise<RunningServer> {
  await checkGit();
  const web = opts.web ?? (await resolveWebAssets());
  mkdirSync(join(opts.dataDir, "repos"), { recursive: true });
  const db = openDb(join(opts.dataDir, "bunhub.db"));
  const ctx: AppContext = {
    db,
    dataDir: opts.dataDir,
    internalSecret: crypto.randomUUID() + crypto.randomUUID(),
    url: "",
    webhooks: undefined as unknown as WebhookDispatcher,
    web,
    demo: opts.demo,
    ready: opts.ready,
  };
  ctx.webhooks = new WebhookDispatcher(ctx, opts.webhooks);
  const host = opts.host ?? "127.0.0.1";
  let server: Bun.Server<undefined>;
  try {
    server = listen(createApp(ctx), host, opts.port, opts.portExplicit ?? true);
  } catch (err) {
    db.close();
    throw err;
  }
  ctx.webhooks.start();
  const port = server.port as number;
  const urlHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  ctx.url = `http://${urlHost}:${port}`;
  return {
    url: ctx.url,
    port,
    ctx,
    async stop() {
      await server.stop(true);
      await ctx.webhooks.stop();
      db.close();
    },
  };
}
