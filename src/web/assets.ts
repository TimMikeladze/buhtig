import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

/** Built UI files keyed by URL path, e.g. "/index.html" and "/assets/index-AbC123.js". */
export type WebAssets = Map<string, Uint8Array>;

/** Reads every file under a Vite output directory. */
export function loadDistDir(distDir: string): WebAssets {
  const assets: WebAssets = new Map();
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const url = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), url);
      else if (entry.isFile()) assets.set(url, new Uint8Array(readFileSync(join(dir, entry.name))));
    }
  };
  walk(distDir, "");
  return assets;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

export function mimeType(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** Vite names build output `<name>-<hash>.<ext>` (hash: base64url), so a hashed file never changes; `.map` files follow their script. */
export function isHashedAsset(path: string): boolean {
  return /^\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+(\.map)?$/.test(path);
}

export const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

/** Headers every UI response carries (assets, index.html, the not-built page). */
export function uiHeaders(contentType: string, cache: string): Headers {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": cache,
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
  });
}
