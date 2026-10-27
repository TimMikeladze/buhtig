import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../server.ts";

/** Identity/org lifecycle writes must use the services that own repository and namespace invariants. */
export const protectIdentityRoutes: MiddlewareHandler<AppEnv> = async (c, next) => {
  const path = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/api\/auth/, "").replace(/\/+$/, "");
  if (c.req.method !== "GET" && (path.startsWith("/organization/") || path.startsWith("/admin/") || path === "/delete-user")) {
    return c.json({ error: { code: "application_api_required", message: "Use /api/v1 for user and organization administration" } }, 403);
  }
  return next();
};
