import type { WebhookTarget } from "../services/webhook-url.ts";

/** Keep TLS/Host checks on the original name while connecting only to its validated address. */
export function pinnedGitHttpArgs(target: WebhookTarget): string[] {
  const host = target.url.hostname.replace(/^\[|\]$/g, "");
  const port = target.url.port || (target.url.protocol === "https:" ? "443" : "80");
  const ip = target.family === 6 ? `[${target.ip}]` : target.ip;
  return ["-c", "http.followRedirects=false", "-c", "http.proxy=", ...(!host.includes(":") ? ["-c", `http.curloptResolve=${host}:${port}:${ip}`] : [])];
}
