/**
 * Better Auth is buhtig's identity layer: users, passwords, sessions, roles, orgs and teams.
 * This module is the only place that constructs it; everything else takes the instance from `AppContext`.
 */
import type { Database } from "bun:sqlite";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { admin } from "better-auth/plugins/admin";
import { organization } from "better-auth/plugins/organization";
import { username as usernamePlugin } from "better-auth/plugins/username";
import { isValidOwner } from "../git/exec.ts";
import { isReservedName } from "../services/names.ts";
import {
  fallbackEmail,
  type GithubAuthConfig,
  githubConfigFromEnv,
  isAdminLogin,
  loginAllowed,
  signupAllowed,
  usernameForLogin,
} from "./github.ts";
import { publicOrigin } from "./origin.ts";

export const SESSION_DAYS = 30;
export const MIN_PASSWORD_LENGTH = 8;

export interface AuthConfig {
  /** Dev mode trusts any request origin, so Vite on another port works. Never set it in production. */
  dev?: boolean;
  /** Believe `X-Forwarded-For` when the server sits behind a proxy you control. */
  trustProxy?: boolean;
  /** Rate limiting is on everywhere but the tests, which would trip the sign-in limit on their own traffic. */
  rateLimit?: boolean;
  /** Sign in with GitHub; null or absent leaves the provider off. */
  github?: GithubAuthConfig | null;
}

/** A 64-hex-char secret kept in `settings`, so a self-hosted server needs no environment variable. */
export function authSecret(db: Database): string {
  const fromEnv = Bun.env.BUHTIG_AUTH_SECRET?.trim();
  if (fromEnv) return fromEnv;
  db.run("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("auth_secret");
  if (row) return row.value;
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  db.query("INSERT INTO settings (key, value) VALUES (?, ?)").run("auth_secret", secret);
  return secret;
}

/**
 * The GitHub provider, or nothing. `mapProfileToUser` is where a GitHub login becomes a buhtig
 * username; it also runs on every sign-in, which is what makes the allowlist a live switch.
 */
function githubProvider(db: Database, cfg: GithubAuthConfig) {
  return {
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    // `off` refuses new users in the library, before a row is ever built; the other policies
    // are decided in the user-create hook, which knows the email an invitation would match.
    disableSignUp: cfg.signup === "off",
    mapProfileToUser: (profile: { login: string; id: string | number; email: string | null; name?: string | null }) => {
      if (!loginAllowed(cfg, profile.login)) {
        throw new APIError("FORBIDDEN", { message: "login_not_allowed", code: "LOGIN_NOT_ALLOWED" });
      }
      const username = usernameForLogin(db, profile.login);
      return {
        username,
        displayUsername: username,
        githubLogin: profile.login.toLowerCase(),
        // GitHub hides private addresses; the noreply one is unique per account, so it still identifies.
        email: profile.email || fallbackEmail(profile.login, profile.id),
        name: profile.name || profile.login,
      };
    },
  };
}

const DESCRIPTION_FIELD = {
  description: { type: "string", required: false, defaultValue: "", input: true },
} as const;

export function authOptions(db: Database, cfg: AuthConfig = {}) {
  const github = cfg.github ?? null;
  return {
    appName: "buhtig",
    database: db,
    secret: authSecret(db),
    telemetry: { enabled: false },
    logger: { level: "error" },
    // No fixed baseURL: the binary is served from whatever host and port the operator picked.
    trustedOrigins: (request?: Request) => {
      if (!request) return [];
      // Behind a TLS-terminating proxy the browser's origin is https while the request arrives as http.
      const own = publicOrigin(request, cfg.trustProxy);
      // Dev: Vite runs on another port, so whatever origin asks is fine. Production: same-origin only.
      if (cfg.dev) return [request.headers.get("origin") ?? own];
      return [own];
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: 1024,
      requireEmailVerification: false,
    },
    socialProviders: github ? { github: githubProvider(db, github) } : {},
    account: {
      accountLinking: {
        enabled: true,
        // A GitHub sign-in whose verified primary email matches a user is that user.
        trustedProviders: ["github"],
        // buhtig has no mail, so no local address is ever verified and the gate would reject
        // every link. Nobody can self-register at someone else's address either: admins create users.
        requireLocalEmailVerified: false,
      },
    },
    user: {
      additionalFields: {
        /** The GitHub login this account signs in with; set by the provider, never by a client. */
        githubLogin: { type: "string", required: false, input: false },
      },
    },
    session: { expiresIn: SESSION_DAYS * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
    advanced: {
      cookiePrefix: "buhtig",
      // A TLS proxy forwards HTTP; its session cookies must still require HTTPS.
      useSecureCookies: cfg.dev ? false : cfg.trustProxy || Bun.env.NODE_ENV === "production" ? true : undefined,
      trustedProxyHeaders: cfg.trustProxy === true,
      ipAddress: { ipAddressHeaders: cfg.trustProxy ? ["x-forwarded-for"] : [] },
    },
    rateLimit: {
      enabled: cfg.rateLimit !== false,
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/username": { window: 15 * 60, max: 10 },
        "/sign-in/email": { window: 15 * 60, max: 10 },
      },
    },
    databaseHooks: {
      user: {
        update: {
          before: async (user: Record<string, unknown>, context) => {
            if (context?.path === "/update-user" && ("username" in user || "displayUsername" in user)) {
              throw new APIError("BAD_REQUEST", { message: "Usernames and display usernames cannot be changed", code: "IMMUTABLE_USERNAME" });
            }
            return { data: user };
          },
        },
        create: {
          // Defence in depth: every user is a repo owner, so no row may reach the table without a usable username.
          before: async (user: Record<string, unknown>) => {
            const name = typeof user.username === "string" ? user.username : "";
            if (!isValidOwner(name) || isReservedName(name)) {
              throw new APIError("BAD_REQUEST", { message: "username must be 1-39 characters of letters, digits, '-' or '_', and not a reserved name" });
            }
            // Only rows the GitHub provider built carry a login; admin- and CLI-created users do not.
            const login = typeof user.githubLogin === "string" ? user.githubLogin : "";
            if (!login || !github) return { data: user };
            const email = typeof user.email === "string" ? user.email : "";
            if (!signupAllowed(github, db, email)) {
              throw new APIError("FORBIDDEN", { message: "signup_disabled", code: "SIGNUP_DISABLED" });
            }
            return { data: isAdminLogin(github, login) ? { ...user, role: "admin" } : user };
          },
        },
      },
    },
    plugins: [
      usernamePlugin({
        immutableUsername: true,
        minUsernameLength: 1,
        maxUsernameLength: 39,
        // Usernames share the URL namespace with organizations.
        usernameValidator: (name) => isValidOwner(name) && !isReservedName(name),
        displayUsernameValidator: (name) => isValidOwner(name) && !isReservedName(name),
      }),
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      organization({
        teams: { enabled: true },
        schema: {
          organization: { additionalFields: DESCRIPTION_FIELD },
          team: { additionalFields: DESCRIPTION_FIELD },
        },
      }),
    ],
  } satisfies BetterAuthOptions;
}

/** The instance, with the plugins' routes and server API typed (that is why `authOptions` is not widened). */
function instance(db: Database, cfg: AuthConfig) {
  return betterAuth(authOptions(db, cfg));
}

export type Auth = ReturnType<typeof instance>;

/** Creates the Better Auth tables if they are missing, then the instance. Safe to call on every start. */
export async function createAuth(db: Database, cfg: AuthConfig = {}): Promise<Auth> {
  const { runMigrations } = await getMigrations(authOptions(db, cfg));
  await runMigrations();
  return instance(db, cfg);
}

/** Reads the dev / proxy switches from the environment (`bun run dev` and `demo` set BUHTIG_DEV). */
export function authConfigFromEnv(overrides: AuthConfig = {}): AuthConfig {
  return {
    dev: overrides.dev ?? Bun.env.BUHTIG_DEV === "1",
    trustProxy: overrides.trustProxy ?? Bun.env.BUHTIG_TRUST_PROXY === "1",
    rateLimit: overrides.rateLimit,
    github: overrides.github !== undefined ? overrides.github : githubConfigFromEnv(),
  };
}
