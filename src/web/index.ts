import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../server.ts";
import { isHashedAsset, loadDistDir, mimeType, uiHeaders, type WebAssets } from "./assets.ts";
import { demoCookie } from "./demo.ts";
import { getEmbeddedAssets } from "./embedded.ts";

export type { WebAssets } from "./assets.ts";

const IMMUTABLE = "public, max-age=31536000, immutable";
const NO_CACHE = "no-cache";

const NOT_BUILT = "<!doctype html><meta charset=\"utf-8\"><title>bunhub</title><p>The web UI is not built. Run <code>bun run build:web</code> and restart.</p>\n";

/** Where the UI comes from: the assets embedded in the compiled binary, else `web/dist` when running from source. */
export async function resolveWebAssets(): Promise<WebAssets> {
  const embedded = await getEmbeddedAssets();
  if (embedded.size > 0) return embedded;
  const dist = join(import.meta.dir, "../../web/dist");
  return existsSync(join(dist, "index.html")) ? loadDistDir(dist) : new Map();
}

/** Paths that belong to the API, hooks, health checks and git smart HTTP: never answered with the SPA. */
export function isSpaExcluded(pathname: string): boolean {
  return (
    /^\/(api|internal|healthz)(\/|$)/.test(pathname) ||
    /^\/[^/]+\/[^/]+\.git(\/|$)/.test(pathname) ||
    // A remote configured without the .git suffix (or a malformed one) still asks for these.
    /\/(info\/refs|git-upload-pack|git-receive-pack)$/.test(pathname)
  );
}

const NO_ASSETS: WebAssets = new Map();

/** Deep links are navigations (Accept lists text/html) or plain clients that accept anything; JSON or image requests get the 404. */
function wantsHtml(accept: string | undefined): boolean {
  const a = accept?.trim();
  return !a || a === "*/*" || a.split(",").some((t) => t.split(";")[0]?.trim() === "text/html");
}

function respond(method: string, body: Uint8Array | string, headers: Headers): Response {
  return new Response(method === "HEAD" ? null : body, { status: 200, headers });
}

/**
 * Serves the UI: exact asset matches (hashed ones immutable), then index.html for navigations to any other GET/HEAD
 * that isn't API, internal, health or git. Everything else falls through to the routes' own 404s.
 */
export function webMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method;
    if (method !== "GET" && method !== "HEAD") return next();
    const ctx = c.get("ctx");
    const assets = ctx.web ?? NO_ASSETS;
    const { pathname } = new URL(c.req.url);

    const file = assets.get(pathname);
    if (file) {
      const cache = isHashedAsset(pathname) ? IMMUTABLE : NO_CACHE;
      return respond(method, file, uiHeaders(mimeType(pathname), cache));
    }
    if (pathname.startsWith("/assets/") || isSpaExcluded(pathname) || !wantsHtml(c.req.header("accept"))) return next();

    const index = assets.get("/index.html");
    const headers = uiHeaders("text/html; charset=utf-8", NO_CACHE);
    if (!index) {
      return new Response(method === "HEAD" ? null : NOT_BUILT, { status: 503, headers });
    }
    if (ctx.demo && method === "GET") {
      const cookie = await demoCookie(ctx, pathname, c.req.raw.headers);
      if (cookie) headers.append("Set-Cookie", cookie);
    }
    return respond(method, index, headers);
  };
}
