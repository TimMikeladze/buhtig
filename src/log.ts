import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./server.ts";

/** `BUHTIG_LOG=none` silences the access log; anything else logs one line per request. */
export function loggingEnabled(): boolean {
  return Bun.env.BUHTIG_LOG !== "none";
}

/** One line per request: method, path, status, milliseconds. No query string, no headers, no bodies. */
export function requestLog(enabled = loggingEnabled()): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!enabled) return next();
    const started = performance.now();
    try {
      await next();
    } finally {
      const ms = Math.round(performance.now() - started);
      const path = new URL(c.req.url).pathname;
      console.log(`${c.req.method} ${path} ${c.res.status} ${ms}ms`);
    }
  };
}
