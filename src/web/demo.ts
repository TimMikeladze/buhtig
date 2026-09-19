import { getCookieValue } from "../auth/cookies.ts";
import type { AppContext } from "../server.ts";
import { createSession, getSessionUser } from "../services/sessions.ts";
import { getUserByUsername } from "../services/users.ts";

const COOKIE = "bunhub_session";
const ATTRS = "Path=/; HttpOnly; SameSite=Lax";

/** One demo session per process, handed to every browser that loads a page, so page loads never pile up session rows. */
const tokens = new WeakMap<AppContext, Promise<string | null>>();

async function demoToken(ctx: AppContext): Promise<string | null> {
  const cached = tokens.get(ctx);
  if (cached) {
    const token = await cached;
    // A logout deletes the shared session: mint a new one rather than hand out a dead token.
    if (token && (await getSessionUser(ctx.db, token))) return token;
  }
  const fresh = (async () => {
    const user = getUserByUsername(ctx.db, "demo");
    return user ? (await createSession(ctx.db, user.id)).token : null;
  })();
  tokens.set(ctx, fresh);
  return fresh;
}

/** The demo server listens on 127.0.0.1, but a browser can be pointed at it by another name (DNS rebinding); only loopback Hosts count. */
function isLoopbackHost(ctx: AppContext, host: string | null): boolean {
  const port = new URL(ctx.url).port;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/**
 * The Set-Cookie for a demo page load, or null to leave the browser's cookies alone. Only top-level navigations get here
 * (the caller checks method and Accept). A live session, whoever it belongs to, is kept; a missing or stale one (a
 * previous demo run's cookie survives on localhost) becomes the demo user's. `/login` is left signed out so another
 * seeded user can sign in, but a stale cookie there is cleared because the API rejects it.
 */
export async function demoCookie(ctx: AppContext, pathname: string, headers: Headers): Promise<string | null> {
  if (!isLoopbackHost(ctx, headers.get("host")) || headers.get("sec-fetch-site") === "cross-site") return null;

  const current = getCookieValue(headers.get("cookie") ?? undefined, COOKIE);
  if (current && (await getSessionUser(ctx.db, current))) return null;
  if (pathname === "/login") return current ? `${COOKIE}=; ${ATTRS}; Max-Age=0` : null;

  const token = await demoToken(ctx);
  return token ? `${COOKIE}=${token}; ${ATTRS}; Max-Age=2592000` : null;
}
