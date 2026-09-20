import { lookup } from "node:dns/promises";
import { ServiceError } from "./errors.ts";

/**
 * Webhook targets are chosen by repo admins, and the server fetches them: without a guard that is a hole straight
 * into whatever the server can reach (cloud metadata at 169.254.169.254, an internal admin panel, localhost).
 * Every hostname is resolved and every address checked before a hook is saved and again before each delivery.
 * `BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1` turns the check off, which is what a homelab on a private network wants
 * (and what buhtig's own tests and `buhtig demo` set, since their receivers are on 127.0.0.1).
 */
export function privateWebhooksAllowed(): boolean {
  return Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS === "1";
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

/** Loopback, private, link-local (including cloud metadata), CGNAT, broadcast and reserved ranges. */
export function isPrivateAddress(address: string): boolean {
  const host = address.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = parseIpv4(host.startsWith("::ffff:") ? host.slice(7) : host);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local, and 169.254.169.254 metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0) return true;
    if (a >= 224) return true; // multicast and reserved
    return false;
  }
  if (host === "::" || host === "::1") return true;
  if (host.startsWith("fe80") || host.startsWith("fc") || host.startsWith("fd")) return true; // link-local, unique-local
  return false;
}

/** Validates the URL's shape, then resolves the host and rejects private targets. Returns the normalised URL. */
export async function checkWebhookUrl(raw: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ServiceError("invalid", "url is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new ServiceError("invalid", "url must be http or https");
  if (raw.length > 2000) throw new ServiceError("invalid", "url is too long");
  if (privateWebhooksAllowed()) return raw;

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isPrivateAddress(host)) throw new ServiceError("invalid", "url must not point at a private or loopback address");
  if (!parseIpv4(host) && !host.includes(":")) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
      throw new ServiceError("invalid", "url must not point at a private or loopback address");
    }
    let addresses: { address: string }[];
    try {
      addresses = await lookup(host, { all: true });
    } catch {
      throw new ServiceError("invalid", `the host ${host} does not resolve`);
    }
    if (addresses.some((a) => isPrivateAddress(a.address))) {
      throw new ServiceError("invalid", "url must not point at a private or loopback address");
    }
  }
  return raw;
}

/**
 * The same guard for any URL the server itself fetches — mirror upstreams included.
 * Webhooks and mirrors are the two places a user picks a target for the server to reach.
 */
export const checkOutboundUrl = checkWebhookUrl;
