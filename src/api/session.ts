import { Hono } from "hono";
import { getConnInfo } from "hono/bun";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import { getCookieValue } from "../auth/cookies.ts";
import { createSession, deleteSession, getSessionUser } from "../services/sessions.ts";
import { verifyPassword } from "../services/users.ts";
import { isReservedName } from "../services/names.ts";
import { ApiError, forbidden, parseBody, unauthorized } from "./errors.ts";

const loginBody = z.object({
  username: z.string().min(1).max(39),
  password: z.string().min(1).max(1024),
});

interface ThrottleEntry {
  failures: number;
  resetAt: number;
}

const loginThrottle = new Map<string, ThrottleEntry>();
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_THROTTLE_ENTRIES = 10000;

function getThrottleKey(username: string, ip: string): string {
  return `${username.toLowerCase()}:${ip}`;
}

function pruneExpiredEntries(): void {
  if (loginThrottle.size > MAX_THROTTLE_ENTRIES) {
    const now = Date.now();
    const toDelete: string[] = [];
    for (const [key, entry] of loginThrottle) {
      if (now >= entry.resetAt) {
        toDelete.push(key);
      }
    }
    for (const key of toDelete) {
      loginThrottle.delete(key);
    }
  }
}

function checkThrottle(key: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = loginThrottle.get(key);

  if (!entry || now >= entry.resetAt) {
    return { allowed: true };
  }

  if (entry.failures >= MAX_FAILURES) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    return { allowed: false, retryAfter };
  }

  return { allowed: true };
}

function recordFailure(key: string): void {
  const now = Date.now();
  const entry = loginThrottle.get(key);

  if (entry && now < entry.resetAt) {
    entry.failures++;
  } else {
    loginThrottle.set(key, { failures: 1, resetAt: now + THROTTLE_WINDOW_MS });
  }

  pruneExpiredEntries();
}

function clearFailures(key: string): void {
  loginThrottle.delete(key);
}

export const sessionRouter = new Hono<AppEnv>();
export const sessionUnauthRouter = new Hono<AppEnv>();

sessionUnauthRouter.get("/session", async (c) => {
  const cookieHeader = c.req.header("cookie");
  const cookie = getCookieValue(cookieHeader, "bunhub_session");
  if (!cookie) return c.json(null);

  const { db } = c.get("ctx");
  const user = await getSessionUser(db, cookie);
  if (!user) return c.json(null);

  return c.json({ id: user.id, username: user.username, email: user.email, is_admin: user.is_admin, created_at: user.created_at });
});

sessionRouter.post("/session", async (c) => {
  const origin = c.req.header("origin");
  const secFetchSite = c.req.header("sec-fetch-site");

  if (origin) {
    const requestUrl = new URL(c.req.url);
    const requestOrigin = `${requestUrl.protocol}//${requestUrl.host}`;

    if (secFetchSite !== "same-origin" && origin !== requestOrigin) {
      throw new ApiError(403, "csrf", "CSRF token invalid or missing");
    }
  }

  const body = await parseBody(c, loginBody);
  const { db } = c.get("ctx");

  let clientIp = "127.0.0.1";
  try {
    const connInfo = getConnInfo(c);
    if (connInfo?.remote.address) {
      clientIp = connInfo.remote.address;
    }
  } catch {
    // c.env has no server; fall back to default
  }
  const throttleKey = getThrottleKey(body.username, clientIp);
  const throttle = checkThrottle(throttleKey);

  if (!throttle.allowed) {
    const retryAfter = throttle.retryAfter || 900;
    return c.json(
      { error: { code: "too_many_requests", message: "Too many login attempts. Please try again later." } },
      429,
      { "Retry-After": String(retryAfter) },
    );
  }

  const user = await verifyPassword(db, body.username, body.password);
  if (!user) {
    recordFailure(throttleKey);
    throw new ApiError(401, "unauthorized", "Invalid username or password");
  }

  clearFailures(throttleKey);
  const { token } = await createSession(db, user.id);

  const secure = c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  c.header("Set-Cookie", `bunhub_session=${token}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}; Max-Age=2592000`);

  return c.json({ id: user.id, username: user.username, email: user.email, is_admin: user.is_admin, created_at: user.created_at });
});

sessionRouter.delete("/session", async (c) => {
  const cookieHeader = c.req.header("cookie");
  const cookie = getCookieValue(cookieHeader, "bunhub_session");
  if (!cookie) return c.body(null, 204);

  const { db } = c.get("ctx");
  await deleteSession(db, cookie);
  c.header("Set-Cookie", "bunhub_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  return c.body(null, 204);
});

sessionRouter.get("/admin/users", (c) => {
  const auth = c.get("auth");
  if (!auth || !auth.user.is_admin) throw forbidden("Admin access required");

  const { db } = c.get("ctx");
  const users = db
    .query<
      { id: number; username: string; email: string; is_admin: number; created_at: string },
      []
    >("SELECT id, username, email, is_admin, created_at FROM users ORDER BY created_at DESC")
    .all();

  return c.json(
    users.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      is_admin: u.is_admin === 1,
      created_at: u.created_at,
    })),
  );
});
