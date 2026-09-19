import { resolve } from "node:path";

export const DEFAULT_PORT = 7070;
export const DEFAULT_HOST = "0.0.0.0";
export const DEFAULT_DATA_DIR = "./buhtig-data";

export interface Config {
  dataDir: string;
  host: string;
  port: number;
  /** True when the port came from --port or $PORT: a busy port is then an error. */
  portExplicit: boolean;
}

export interface ConfigFlags {
  port?: string;
  host?: string;
  data?: string;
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
  };
}
