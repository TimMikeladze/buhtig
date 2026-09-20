import type { MiddlewareHandler } from "hono";
import { getConnInfo } from "hono/bun";
import type { AppEnv } from "../server.ts";

/**
 * A fixed-window limiter for `/api/v1` writes, keyed by caller (user id when known, else IP).
 * Better Auth rate-limits its own routes; this covers ours. In memory, so it is per process, like Better Auth's default.
 */
const WINDOW_MS = 60_000;
const MAX_WRITES = 120;
const MAX_ENTRIES = 10_000;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

interface Window {
  count: number;
  resetAt: number;
}

const windows = new Map<string, Window>();

export function resetRateLimits(): void {
  windows.clear();
}

/** Client IP: the socket address, or `X-Forwarded-For` when the operator says a proxy is in front. */
export function clientIp(c: { req: { header(name: string): string | undefined } }, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header("x-forwarded-for");
    const first = forwarded?.split(",")[0]?.trim();
    if (first) return first;
  }
  try {
    // biome-ignore lint/suspicious/noExplicitAny: getConnInfo wants the full Hono context.
    return getConnInfo(c as any)?.remote.address ?? "127.0.0.1";
  } catch {
    return "127.0.0.1";
  }
}

export function rateLimit(max = MAX_WRITES, windowMs = WINDOW_MS): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!WRITE_METHODS.has(c.req.method)) return next();
    const ctx = c.get("ctx");
    if (ctx.rateLimit === false) return next();
    const auth = c.get("auth");
    const key = auth ? `u:${auth.user.id}` : `ip:${clientIp(c, ctx.trustProxy === true)}`;
    const now = Date.now();
    const current = windows.get(key);
    const window = current && now < current.resetAt ? current : { count: 0, resetAt: now + windowMs };
    window.count++;
    windows.set(key, window);
    if (windows.size > MAX_ENTRIES) {
      for (const [k, w] of windows) if (now >= w.resetAt) windows.delete(k);
    }
    if (window.count > max) {
      const retryAfter = Math.ceil((window.resetAt - now) / 1000);
      return c.json({ error: { code: "too_many_requests", message: "Too many requests. Slow down." } }, 429, {
        "Retry-After": String(retryAfter),
      });
    }
    return next();
  };
}
