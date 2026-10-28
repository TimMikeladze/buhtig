import { resolve } from "node:path";

export const DEFAULT_PORT = 7070;
export const DEFAULT_HOST = "0.0.0.0";
export const DEFAULT_DATA_DIR = "./buhtig-data";

/** What this instance is allowed to do beyond hosting its own repos. Both default to on. */
export interface Features {
  /** Pull replication: mirrors, remotes, the sync scheduler and the `buhtig mirror` CLI. */
  mirrors: boolean;
  /** Publishing this instance to peers: `/.well-known/buhtig` and `/api/v1/federation/repos`. */
  federation: boolean;
  /** CI: recording workflow runs, the runner protocol and the `/actions/*` API. */
  actions: boolean;
}

export interface Config {
  dataDir: string;
  host: string;
  port: number;
  /** True when the port came from --port or $PORT: a busy port is then an error. */
  portExplicit: boolean;
  /** Origin advertised to runners and other remote clients. */
  publicUrl?: string;
  features: Features;
}

export interface ConfigFlags {
  port?: string;
  host?: string;
  data?: string;
}

/** `0`, `off`, `false` and `no` turn a feature off; anything else (including unset) leaves it on. */
export function featureEnabled(raw: string | undefined): boolean {
  const value = (raw ?? "").trim().toLowerCase();
  return !(value === "0" || value === "off" || value === "false" || value === "no");
}

export function featuresFromEnv(env: Record<string, string | undefined> = Bun.env): Features {
  return { mirrors: featureEnabled(env.BUHTIG_MIRRORS), federation: featureEnabled(env.BUHTIG_FEDERATION), actions: featureEnabled(env.BUHTIG_ACTIONS) };
}

/** Hosting under a URL prefix is unsupported: every API and git route starts at the origin. */
export function validatePublicUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("BUHTIG_PUBLIC_URL must be an absolute HTTP or HTTPS origin"); }
  if (!/^https?:\/\/[^\s/@?#\\]+\/?$/i.test(raw) || !/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("BUHTIG_PUBLIC_URL must be an HTTP or HTTPS origin without credentials, path, query or fragment");
  }
  return url.origin;
}

export function publicUrlOf(ctx: { url: string; publicUrl?: string }): string {
  return ctx.publicUrl ?? ctx.url;
}

function parsePort(raw: string, source: string): number {
  if (!/^\d+$/.test(raw)) throw new Error(`invalid port from ${source}: ${raw}`);
  const port = Number(raw);
  if (port > 65535) throw new Error(`invalid port from ${source}: ${raw}`);
  return port;
}

/** Port precedence: --port, else $PORT, else 7070 (the default may fall back to the next free port). */
export function loadConfig(flags: ConfigFlags = {}, env: Record<string, string | undefined> = Bun.env): Config {
  let port = DEFAULT_PORT;
  let portExplicit = false;
  if (flags.port !== undefined) {
    port = parsePort(flags.port, "--port");
    portExplicit = true;
  } else if (env.PORT) {
    port = parsePort(env.PORT, "$PORT");
    portExplicit = true;
  }
  return {
    dataDir: resolve(flags.data ?? env.BUHTIG_DATA ?? DEFAULT_DATA_DIR),
    host: flags.host ?? DEFAULT_HOST,
    port,
    portExplicit,
    publicUrl: validatePublicUrl(env.BUHTIG_PUBLIC_URL),
    features: featuresFromEnv(env),
  };
}
