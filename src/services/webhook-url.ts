import { request as httpRequest, type IncomingMessage } from "node:http";
import { lookup } from "node:dns/promises";
import { connect as tcpConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { ServiceError } from "./errors.ts";

/**
 * Webhook targets are chosen by repo admins, and the server fetches them: without a guard that is a hole straight
 * into whatever the server can reach (cloud metadata at 169.254.169.254, an internal admin panel, localhost).
 * Every hostname is resolved and every address checked before a hook is saved and again before each delivery —
 * and each delivery goes to the address the check saw (`deliverPinned`), so a rebinding DNS server cannot slip
 * a private IP in between the two. `BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1` turns the check off, which is what a homelab
 * on a private network wants (and what buhtig's own tests and `buhtig demo` set, since their receivers are on
 * 127.0.0.1).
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

/** An IPv6 address as its 8 numeric groups, or null. Handles `::` compression; rejects embedded IPv4 (handled by the caller). */
function ipv6Groups(host: string): number[] | null {
  const halves = host.split("::");
  if (halves.length > 2) return null;
  const groups = (half: string) => (half === "" ? [] : half.split(":").map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN)));
  const head = groups(halves[0] ?? "");
  const tail = halves.length === 2 ? groups(halves[1] ?? "") : [];
  if (head.some(Number.isNaN) || tail.some(Number.isNaN)) return null;
  if (halves.length === 2) {
    if (head.length + tail.length > 7) return null;
    return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
  }
  return head.length === 8 ? head : null;
}

/** Loopback, private, link-local (including cloud metadata), CGNAT, broadcast and reserved ranges. */
export function isPrivateAddress(address: string): boolean {
  const host = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = host.startsWith("::ffff:") && host.includes(".") ? host.slice(7) : null;
  const v4 = parseIpv4(mapped ?? host);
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
  const groups = ipv6Groups(host);
  if (groups) {
    if (groups[0] === 0x2001 && groups[1] === 0) return true; // Teredo
    if (groups[0] === 0x2002) {
      // 6to4 carries a public IPv4 in groups 1-2; judge it by the v4 rules above
      const embedded = [groups[1]! >> 8, groups[1]! & 0xff, groups[2]! >> 8, groups[2]! & 0xff];
      return isPrivateAddress(embedded.join("."));
    }
  }
  return false;
}

function parseHookUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ServiceError("invalid", "url is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new ServiceError("invalid", "url must be http or https");
  if (raw.length > 2000) throw new ServiceError("invalid", "url is too long");
  return parsed;
}

/** A webhook target after shape checks: the URL, and the address deliveries are pinned to. */
export interface WebhookTarget {
  url: URL;
  ip: string;
  family: 4 | 6;
}

/**
 * Validates the URL, resolves the host once, and rejects private targets (unless allowed). The resolved
 * address is what `deliverPinned` connects to, so the check and the fetch see the same host.
 */
export async function resolveWebhookTarget(raw: string): Promise<WebhookTarget> {
  const parsed = parseHookUrl(raw);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const guard = !privateWebhooksAllowed();
  if (parseIpv4(host)) {
    if (guard && isPrivateAddress(host)) throw new ServiceError("invalid", "url must not point at a private or loopback address");
    return { url: parsed, ip: host, family: 4 };
  }
  if (host.includes(":")) {
    if (guard && isPrivateAddress(host)) throw new ServiceError("invalid", "url must not point at a private or loopback address");
    return { url: parsed, ip: host, family: 6 };
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    if (guard) throw new ServiceError("invalid", "url must not point at a private or loopback address");
  }
  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new ServiceError("invalid", `the host ${host} does not resolve`);
  }
  if (guard && addresses.some((a) => isPrivateAddress(a.address))) {
    throw new ServiceError("invalid", "url must not point at a private or loopback address");
  }
  const first = addresses[0]!;
  return { url: parsed, ip: first.address, family: first.family === 6 ? 6 : 4 };
}

/** Validates the URL's shape, then resolves the host and rejects private targets. Returns the normalised URL. */
export async function checkWebhookUrl(raw: string): Promise<string> {
  const parsed = parseHookUrl(raw);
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
 * POSTs one webhook delivery to the address `resolveWebhookTarget` picked, over a socket opened to that
 * exact IP — never re-resolving the name. TLS still verifies the certificate against the original
 * hostname (`servername`), and redirects are not followed.
 */
export async function deliverPinned(
  target: WebhookTarget,
  headers: Record<string, string>,
  body: string,
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<Response> {
  const { url, ip, family } = target;
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  const socket = await new Promise<Socket>((resolve, reject) => {
    const s = tcpConnect({ host: ip, family, port }, () => resolve(s));
    s.once("error", reject);
  });
  const conn = url.protocol === "https:" ? tlsConnect({ socket, servername: url.hostname }) : socket;
  const req = httpRequest({
    createConnection: () => conn,
    method: "POST",
    path: `${url.pathname}${url.search}`,
    headers: { ...headers, host: url.host, connection: "close" },
  });
  const fail = (message: string, name: string) => {
    const err = new Error(message);
    err.name = name;
    req.destroy(err);
    socket.destroy();
  };
  const timer = setTimeout(() => fail(`timed out after ${opts.timeoutMs}ms`, "TimeoutError"), opts.timeoutMs);
  const onAbort = () => fail("cancelled", "AbortError");
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const cleanup = () => {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
    socket.destroy();
  };
  try {
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      req.once("response", resolve);
      req.once("error", reject);
      req.end(body);
    });
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(Buffer.from(chunk));
    const outHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(res.headers)) {
      if (value !== undefined) outHeaders[key] = Array.isArray(value) ? value.join(", ") : String(value);
    }
    return new Response(new Uint8Array(Buffer.concat(chunks)), { status: res.statusCode ?? 502, headers: outHeaders });
  } finally {
    cleanup();
  }
}

/**
 * The same guard for any URL the server itself fetches — mirror upstreams included.
 * Webhooks and mirrors are the two places a user picks a target for the server to reach.
 */
export const checkOutboundUrl = checkWebhookUrl;
