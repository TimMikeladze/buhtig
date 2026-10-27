import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ZodType, z } from "zod";
import { ServiceError, STATUS_BY_CODE } from "../services/errors.ts";

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429;

/** An error the API reports as `{ "error": { "code", "message" } }`. */
export class ApiError extends Error {
  constructor(
    public status: ErrorStatus,
    public code: string,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const unauthorized = (message = "Authentication required", scheme = 'Bearer realm="buhtig"') =>
  new ApiError(401, "unauthorized", message, { "WWW-Authenticate": scheme });
export const forbidden = (message = "Forbidden") => new ApiError(403, "forbidden", message);
export const notFound = (message = "Not found") => new ApiError(404, "not_found", message);

export function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

/** Hono `onError` handler: known errors keep their status, everything else is a logged 500 with no detail. */
export function handleError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status, err.headers);
  if (err instanceof ServiceError) return c.json(errorBody(err.code, err.message), STATUS_BY_CODE[err.code]);
  console.error(err);
  return c.json(errorBody("internal", "Internal server error"), 500);
}

/** Reads and validates a JSON body with zod; failures are 400 `validation_failed`. */
export async function parseBody<T extends ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
    throw new ApiError(400, "validation_failed", message);
  }
  return parsed.data;
}
