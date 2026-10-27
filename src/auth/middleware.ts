import type { MiddlewareHandler } from "hono";
import { unauthorized } from "../api/errors.ts";
import type { AppContext, AppEnv } from "../server.ts";
import { authenticateToken } from "../services/tokens.ts";
import { getUserById, verifyPassword, type User } from "../services/users.ts";
import { passwordAttempt } from "./password-limit.ts";
import type { Context } from "hono";

export interface AuthInfo {
  user: User;
  /** The token that authenticated the request; null when a password or a session was used. */
  tokenId: number | null;
  /** True when authenticated by the Better Auth session cookie. */
  isSessionAuth?: boolean;
}

export interface AuthOptions {
  /** Also accept the user's password as the basic-auth password (git clients). */
  allowPassword?: boolean;
  /** WWW-Authenticate value sent with a 401. */
  challenge?: string;
}

async function resolveCredentials(ctx: AppContext, header: string, opts: AuthOptions, c: Context<AppEnv>): Promise<AuthInfo | null> {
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
    if (opts.allowPassword) {
      const success = passwordAttempt(c, username);
      if (secret.length > 1024) return null;
      const user = await verifyPassword(ctx.auth, ctx.db, username, secret);
      if (user) { success(); return { user, tokenId: null }; }
    }
  }
  return null;
}

/** The Better Auth session behind this request's cookies, as a buhtig user. */
export async function sessionUser(ctx: AppContext, headers: Headers): Promise<User | null> {
  if (!headers.get("cookie")) return null;
  const session = await ctx.auth.api.getSession({ headers });
  if (!session?.user?.id) return null;
  const user = getUserById(ctx.db, session.user.id);
  return user && !user.banned ? user : null;
}

/**
 * Sets `auth` on the context: a bearer token, git basic auth, or the Better Auth session cookie.
 * Bad, expired or revoked credentials are a 401 even on routes anonymous users could read.
 */
export function authenticate(opts: AuthOptions = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    if (header) {
      const auth = await resolveCredentials(c.get("ctx"), header, opts, c);
      if (!auth) throw unauthorized("Invalid, expired or revoked credentials", opts.challenge);
      c.set("auth", auth);
      return next();
    }

    const user = await sessionUser(c.get("ctx"), c.req.raw.headers);
    c.set("auth", user ? { user, tokenId: null, isSessionAuth: true } : null);
    return next();
  };
}

/** Returns the signed-in caller or throws 401. */
export function requireAuth(c: { get(key: "auth"): AuthInfo | null }, opts: AuthOptions = {}): AuthInfo {
  const auth = c.get("auth");
  if (!auth) throw unauthorized(undefined, opts.challenge);
  return auth;
}
