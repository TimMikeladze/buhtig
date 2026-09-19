import type { MiddlewareHandler } from "hono";
import { unauthorized } from "../api/errors.ts";
import type { AppContext, AppEnv } from "../server.ts";
import { authenticateToken } from "../services/tokens.ts";
import { getSessionUser } from "../services/sessions.ts";
import { getUserByUsername, verifyPassword, type User } from "../services/users.ts";

export interface AuthInfo {
  user: User;
  /** The token that authenticated the request; null when a password was used (git basic auth only). */
  tokenId: number | null;
  /** True when authenticated via session cookie. */
  isSessionAuth?: boolean;
}

export interface AuthOptions {
  /** Also accept the user's password as the basic-auth password (git clients). */
  allowPassword?: boolean;
  /** WWW-Authenticate value sent with a 401. */
  challenge?: string;
}

async function resolveCredentials(ctx: AppContext, header: string, opts: AuthOptions): Promise<AuthInfo | null> {
  const space = header.indexOf(" ");
  const scheme = (space < 0 ? header : header.slice(0, space)).toLowerCase();
  const value = space < 0 ? "" : header.slice(space + 1).trim();
  if (!value) return null;

  if (scheme === "bearer") {
    const hit = authenticateToken(ctx.db, value);
    return hit ? { user: hit.user, tokenId: hit.tokenId } : null;
  }

  if (scheme === "basic") {
    let decoded: string;
    try {
      decoded = Buffer.from(value, "base64").toString("utf8");
    } catch {
      return null;
    }
    const colon = decoded.indexOf(":");
    if (colon < 0) return null;
    const username = decoded.slice(0, colon);
    const secret = decoded.slice(colon + 1);
    if (!secret) return null;
    const hit = authenticateToken(ctx.db, secret);
    if (hit) {
      // The username must belong to the token (git clients often send a placeholder, which is rejected: use the real name).
      return hit.user.username.toLowerCase() === username.toLowerCase() ? { user: hit.user, tokenId: hit.tokenId } : null;
    }
    if (opts.allowPassword && getUserByUsername(ctx.db, username)) {
      const user = await verifyPassword(ctx.db, username, secret);
      if (user) return { user, tokenId: null };
    }
  }
  return null;
}

export function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(";");
  for (const cookie of cookies) {
    const [key, value] = cookie.trim().split("=");
    if (key === name) return value || null;
  }
  return null;
}

/**
 * Sets `auth` on the context. No Authorization header means check for session cookie.
 * Bad, expired or revoked credentials are a 401 even on routes anonymous users could read.
 */
export function authenticate(opts: AuthOptions = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    if (header) {
      const auth = await resolveCredentials(c.get("ctx"), header, opts);
      if (!auth) throw unauthorized("Invalid, expired or revoked credentials", opts.challenge);
      c.set("auth", auth);
      return next();
    }

    const cookieHeader = c.req.header("cookie");
    const sessionToken = getCookieValue(cookieHeader, "bunhub_session");
    if (sessionToken) {
      const user = await getSessionUser(c.get("ctx").db, sessionToken);
      if (!user) throw unauthorized("Invalid or expired session", opts.challenge);
      c.set("auth", { user, tokenId: null, isSessionAuth: true });
      return next();
    }

    c.set("auth", null);
    return next();
  };
}

/** Returns the signed-in caller or throws 401. */
export function requireAuth(c: { get(key: "auth"): AuthInfo | null }, opts: AuthOptions = {}): AuthInfo {
  const auth = c.get("auth");
  if (!auth) throw unauthorized(undefined, opts.challenge);
  return auth;
}
