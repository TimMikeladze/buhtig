import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import { createSession, deleteSession, getSessionUser } from "../services/sessions.ts";
import { verifyPassword } from "../services/users.ts";
import { ApiError, forbidden, parseBody, unauthorized } from "./errors.ts";

const loginBody = z.object({
  username: z.string().min(1).max(39),
  password: z.string().min(1).max(1024),
});

const RESERVED_NAMES = new Set([
  "api",
  "admin",
  "login",
  "logout",
  "new",
  "orgs",
  "settings",
  "assets",
  "internal",
  "healthz",
  "explore",
  "dashboard",
]);

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name.toLowerCase());
}

interface ThrottleEntry {
  failures: number;
  resetAt: number;
}

const loginThrottle = new Map<string, ThrottleEntry>();
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;

function getThrottleKey(username: string, ip: string): string {
  return `${username.toLowerCase()}:${ip}`;
}

function checkThrottle(key: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = loginThrottle.get(key);

  if (!entry || now >= entry.resetAt) {
    loginThrottle.set(key, { failures: 0, resetAt: now + THROTTLE_WINDOW_MS });
    return { allowed: true };
  }

  if (entry.failures >= MAX_FAILURES) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    return { allowed: false, retryAfter };
  }

  return { allowed: true };
}

function recordFailure(key: string): void {
  const entry = loginThrottle.get(key);
  if (entry && Date.now() < entry.resetAt) {
    entry.failures++;
  }
}

function clearFailures(key: string): void {
  loginThrottle.delete(key);
}

export const sessionRouter = new Hono<AppEnv>();

sessionRouter.post("/session", async (c) => {
  const body = await parseBody(c, loginBody);
  const { db } = c.get("ctx");

  const clientIp = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1";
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

function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(";");
  for (const cookie of cookies) {
    const [key, value] = cookie.trim().split("=");
    if (key === name) return value || null;
  }
  return null;
}

sessionRouter.delete("/session", async (c) => {
  const cookieHeader = c.req.header("cookie");
  const cookie = getCookieValue(cookieHeader, "bunhub_session");
  if (!cookie) return c.body(null, 204);

  const { db } = c.get("ctx");
  await deleteSession(db, cookie);
  c.header("Set-Cookie", "bunhub_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  return c.body(null, 204);
});

sessionRouter.get("/session", async (c) => {
  const cookieHeader = c.req.header("cookie");
  const cookie = getCookieValue(cookieHeader, "bunhub_session");
  if (!cookie) throw unauthorized();

  const { db } = c.get("ctx");
  const user = await getSessionUser(db, cookie);
  if (!user) throw unauthorized();

  return c.json({ id: user.id, username: user.username, email: user.email, is_admin: user.is_admin, created_at: user.created_at });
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
