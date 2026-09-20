/**
 * The only module that imports Better Auth in the browser. Screens go through `session.ts` or the helpers here,
 * so if the auth library ever changes, one file changes with it.
 */
import { createAuthClient } from "better-auth/client";
import { adminClient, usernameClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  // Same origin as the app; the server derives its own base URL per request.
  basePath: "/api/auth",
  plugins: [usernameClient(), adminClient()],
});

/** Better Auth returns `{ data, error }` rather than throwing; screens want the throw. */
export function unwrap<T>(result: { data: T | null; error?: { message?: string; status?: number } | null }): T {
  if (result.error) {
    const err = new Error(result.error.message || "Request failed") as Error & { status?: number };
    err.status = result.error.status;
    throw err;
  }
  return result.data as T;
}

/** One row of `listSessions`. Better Auth parses its dates, so these are `Date`s, not strings. */
export interface SessionRow {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  userAgent?: string | null;
  ipAddress?: string | null;
  token: string;
}

/** One row of `listAccounts`: a way into this user (`credential` for the password, `github` for OAuth). */
export interface AccountRow {
  id: string;
  providerId: string;
  accountId: string;
  createdAt: Date;
}
