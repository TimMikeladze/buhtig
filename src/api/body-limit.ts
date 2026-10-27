import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../server.ts";
import { ApiError } from "./errors.ts";

export const MAX_JSON_BYTES = 1024 * 1024;

/** Binary handlers enforce their own limits while writing to disk. */
function binaryUpload(method: string, path: string): boolean {
  return (method === "PUT" && /^\/api\/v1\/actions-results\/blobs\/[^/]+\/[^/]+$/.test(path)) ||
    (method === "PATCH" && /^\/api\/v1\/actions-cache\/_apis\/artifactcache\/caches\/[^/]+$/.test(path)) ||
    (method === "POST" && /^\/api\/v1\/repos\/[^/]+\/[^/]+\/releases\/[^/]+\/assets$/.test(path));
}

/** Count actual bytes as the handler reads, so authentication can run before consumption. */
export function limitRequestBody(maxBytes = MAX_JSON_BYTES): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const raw = c.req.raw;
    if (!raw.body || binaryUpload(raw.method, c.req.path) || !(c.req.path.startsWith("/api/") || c.req.path.startsWith("/internal/"))) return next();
    const overflow = () => c.json({ error: { code: "payload_too_large", message: `Request body must be at most ${maxBytes} bytes` } }, 413);
    const length = raw.headers.get("content-length");
    if (length && /^\d+$/.test(length) && Number(length) > maxBytes) return overflow();
    let bytes = 0;
    let exceeded = false;
    const reader = raw.body.getReader();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) { controller.close(); return; }
          bytes += chunk.value.byteLength;
          if (bytes > maxBytes) {
            exceeded = true;
            void reader.cancel().catch(() => {});
            controller.error(new ApiError(413, "payload_too_large", "Request body is too large"));
            return;
          }
          controller.enqueue(chunk.value);
        } catch (err) { controller.error(err); }
      },
      cancel(reason) { return reader.cancel(reason); },
    }, { highWaterMark: 0 });
    c.req.raw = new Request(raw, { body: stream });
    await next();
    if (!c.req.raw.bodyUsed) void reader.cancel().catch(() => {});
    // Some library handlers convert body read failures to validation errors.
    if (exceeded) c.res = overflow();
  };
}
