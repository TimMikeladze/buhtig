import type { Context } from "hono";
import { clientIp } from "../api/ratelimit.ts";
import { ApiError } from "../api/errors.ts";
import type { AppContext, AppEnv } from "../server.ts";

interface Window { count: number; resetAt: number }
const windows = new WeakMap<AppContext, Map<string, Window>>();
const WINDOW_MS = 15 * 60_000;
const MAX_ENTRIES = 10_000;

/** Reserve a password check before hashing. Git discovery and RPC use the same account/IP windows. */
export function passwordAttempt(c: Context<AppEnv>, username: string): () => void {
  const ctx = c.get("ctx");
  if (ctx.rateLimit === false) return () => {};
  let state = windows.get(ctx);
  if (!state) { state = new Map(); windows.set(ctx, state); }
  const now = Date.now();
  for (const [key, value] of state) if (value.resetAt <= now) state.delete(key);
  const accountKey = `user:${username.toLowerCase().slice(0, 256)}`;
  const ipKey = `ip:${clientIp(c, ctx.trustProxy === true)}`;
  const limits = [{ key: accountKey, max: 10 }, { key: ipKey, max: 100 }];
  for (const { key, max } of limits) {
    const current = state.get(key);
    if ((current && current.count >= max) || (!current && state.size >= MAX_ENTRIES)) {
      const retry = Math.max(1, Math.ceil(((current?.resetAt ?? now + WINDOW_MS) - now) / 1000));
      throw new ApiError(429, "too_many_requests", "Too many password attempts", { "Retry-After": String(retry) });
    }
  }
  for (const { key } of limits) {
    const current = state.get(key) ?? { count: 0, resetAt: now + WINDOW_MS };
    current.count++;
    state.set(key, current);
  }
  // Successful Git operations may make several requests; only failures retain the account budget.
  const reservedIp = state.get(ipKey)!;
  let refunded = false;
  return () => {
    if (refunded) return;
    refunded = true;
    state!.delete(accountKey);
    if (state!.get(ipKey) === reservedIp) {
      reservedIp.count = Math.max(0, reservedIp.count - 1);
      if (!reservedIp.count) state!.delete(ipKey);
    }
  };
}
