import type { QueryClient } from "@tanstack/react-query";
import { api } from "./api.ts";
import type { User } from "./types.ts";

/** Shared by the login page and the authenticated layout; `null` when signed out. */
export const SESSION_KEY = ["session"] as const;

const FRESH_MS = 15_000;

/**
 * Who is signed in, in buhtig's own shape (`is_admin`, `username`), not Better Auth's.
 * `GET /api/v1/user` is 401 when signed out, which here is simply "nobody".
 */
export async function fetchSession(): Promise<User | null> {
  try {
    return await api.get<User>("/user", { noRedirect: true });
  } catch (error) {
    if ((error as { status?: number }).status === 401) return null;
    throw error;
  }
}

/** The current user, never trusting a cached "signed out"; a cached user is trusted for a few seconds. */
export function ensureSession(queryClient: QueryClient): Promise<User | null> {
  const signedIn = queryClient.getQueryData<User | null>(SESSION_KEY) != null;
  return queryClient.fetchQuery({ queryKey: SESSION_KEY, queryFn: fetchSession, staleTime: signedIn ? FRESH_MS : 0 });
}
