import type { QueryClient } from "@tanstack/react-query";
import { api } from "./api.ts";
import type { User } from "./types.ts";

/** Shared by the login page and the authenticated layout; `null` when signed out. */
export const SESSION_KEY = ["session"] as const;

const FRESH_MS = 15_000;

/** `GET /session`: 200 with the user, or 200 `null` (a 401 would be a console error on /login). */
export function fetchSession(): Promise<User | null> {
  return api.get<User | null>("/session", { noRedirect: true });
}

/** The current user, never trusting a cached "signed out"; a cached user is trusted for a few seconds. */
export function ensureSession(queryClient: QueryClient): Promise<User | null> {
  const signedIn = queryClient.getQueryData<User | null>(SESSION_KEY) != null;
  return queryClient.fetchQuery({ queryKey: SESSION_KEY, queryFn: fetchSession, staleTime: signedIn ? FRESH_MS : 0 });
}
