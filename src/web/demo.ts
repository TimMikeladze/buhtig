import type { AppContext } from "../server.ts";
import { sessionUser } from "../auth/middleware.ts";

/** The password every seeded demo account has; the demo data is thrown away on exit. */
export const DEMO_PASSWORD = "demo-password";

/** One demo session per process, handed to every browser that loads a page, so page loads never pile up session rows. */
const cookies = new WeakMap<AppContext, Promise<string | null>>();

/** Signs in as `demo` through Better Auth and keeps its Set-Cookie, so the demo cookie is exactly what a real sign-in sets. */
async function demoCookieValue(ctx: AppContext): Promise<string | null> {
  const cached = cookies.get(ctx);
  if (cached) {
    const header = await cached;
    // A sign-out kills the shared session: mint a new one rather than hand out a dead cookie.
    if (header && (await sessionUser(ctx, new Headers({ cookie: header.split(";")[0] as string })))) return header;
  }
  const fresh = (async () => {
    const res = await ctx.auth.api.signInUsername({
      body: { username: "demo", password: DEMO_PASSWORD },
      asResponse: true,
      headers: new Headers({ origin: ctx.url }),
    });
    return res.headers.get("set-cookie");
  })();
  cookies.set(ctx, fresh);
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

  const current = headers.get("cookie");
  if (current && (await sessionUser(ctx, headers))) return null;
  const clear = "buhtig.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
  if (pathname === "/login") return current?.includes("buhtig.session_token=") ? clear : null;

  return await demoCookieValue(ctx);
}
