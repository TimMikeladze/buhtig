import type { MiddlewareHandler } from "hono";
import { publicOrigin } from "./origin.ts";
import { ApiError } from "../api/errors.ts";
import type { AppEnv } from "../server.ts";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function csrfCheck(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get("auth");
    const method = c.req.method;

    if (auth?.isSessionAuth && WRITE_METHODS.has(method)) {
      const origin = c.req.header("origin");
      const secFetchSite = c.req.header("sec-fetch-site");

      if (secFetchSite === "same-origin") {
        return next();
      }

      const requestOrigin = publicOrigin(c.req.raw, c.get("ctx")?.trustProxy);

      if (origin && origin === requestOrigin) {
        return next();
      }

      throw new ApiError(403, "csrf", "CSRF token invalid or missing");
    }

    return next();
  };
}
