/**
 * Sign in with GitHub: the buhtig-shaped decisions around Better Auth's `github` provider.
 *
 * Better Auth does the OAuth dance; what it cannot decide for us is whether a GitHub identity it
 * has never seen may become a buhtig user, and what that user is called — a username is also a
 * repo owner and a URL segment. See docs/github-oauth-spec.md.
 */
import type { Database } from "bun:sqlite";
import { isValidOwner } from "../git/exec.ts";
import { isReservedName } from "../services/names.ts";

/** What happens the first time a GitHub identity that matches no buhtig user signs in. */
export type GithubSignupPolicy = "off" | "invite" | "open";

export interface GithubAuthConfig {
  clientId: string;
  clientSecret: string;
  signup: GithubSignupPolicy;
  /** GitHub logins allowed to sign in at all; empty means no restriction. */
  allowedLogins: string[];
  /** GitHub logins made admin when their buhtig user is created. */
  adminLogins: string[];
}

const POLICIES: GithubSignupPolicy[] = ["off", "invite", "open"];

function logins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Reads the provider from the environment. Returns null when it is not configured at all;
 * throws when it is half-configured, because a button that silently fails is worse than a refusal.
 */
export function githubConfigFromEnv(env: Record<string, string | undefined> = Bun.env): GithubAuthConfig | null {
  const clientId = env.BUHTIG_GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.BUHTIG_GITHUB_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new Error("GitHub sign-in needs both BUHTIG_GITHUB_CLIENT_ID and BUHTIG_GITHUB_CLIENT_SECRET");
  }
  const raw = (env.BUHTIG_GITHUB_SIGNUP ?? "off").trim().toLowerCase();
  const signup = POLICIES.find((p) => p === raw);
  if (!signup) throw new Error(`invalid BUHTIG_GITHUB_SIGNUP: ${raw} (expected off, invite or open)`);
  return {
    clientId,
    clientSecret,
    signup,
    allowedLogins: logins(env.BUHTIG_GITHUB_LOGINS),
    adminLogins: logins(env.BUHTIG_GITHUB_ADMIN_LOGINS),
  };
}

/** Empty allowlist means everyone; otherwise the GitHub login must be on it. Checked on every sign-in. */
export function loginAllowed(cfg: GithubAuthConfig, login: string): boolean {
  return cfg.allowedLogins.length === 0 || cfg.allowedLogins.includes(login.trim().toLowerCase());
}

export function isAdminLogin(cfg: GithubAuthConfig, login: string): boolean {
  return cfg.adminLogins.includes(login.trim().toLowerCase());
}

function usernameTaken(db: Database, name: string): boolean {
  const user = db.query<{ id: string }, [string]>("SELECT id FROM user WHERE username = ?").get(name);
  if (user) return true;
  // A username may not collide with an org slug either: both live in the same `/<owner>` namespace.
  const org = db.query<{ id: string }, [string]>("SELECT id FROM organization WHERE slug = ?").get(name);
  return Boolean(org);
}

/**
 * A buhtig username for a GitHub login: lowercased, stripped of characters buhtig does not allow,
 * and suffixed until it is neither reserved nor taken. The original login is kept on the user row.
 */
export function usernameForLogin(db: Database, login: string): string {
  const cleaned = login.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const base = isValidOwner(cleaned) ? cleaned : "gh";
  let candidate = base;
  for (let n = 2; isReservedName(candidate) || usernameTaken(db, candidate); n++) {
    const suffix = `-${n}`;
    candidate = `${base.slice(0, 39 - suffix.length)}${suffix}`;
  }
  return candidate;
}

/** True when some org has a pending, unexpired invitation for this email (the `invite` policy). */
export function hasPendingInvitation(db: Database, email: string): boolean {
  const row = db
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM invitation WHERE email = ? COLLATE NOCASE AND status = 'pending' AND expiresAt > ? LIMIT 1",
    )
    .get(email, new Date().toISOString());
  return Boolean(row);
}

/** May a GitHub identity with this email become a new buhtig user? */
export function signupAllowed(cfg: GithubAuthConfig, db: Database, email: string): boolean {
  if (cfg.signup === "open") return true;
  if (cfg.signup === "invite") return hasPendingInvitation(db, email);
  return false;
}

/** GitHub keeps private emails behind this domain; it is a real, deliverable-to-nobody address. */
export function fallbackEmail(login: string, id: string | number): string {
  return `${id}+${login.toLowerCase()}@users.noreply.github.com`;
}
