import type { ApiErrorBody } from "./types.ts";
import { isSafePath } from "./url-safety.ts";

export type * from "./types.ts";

const BASE = "/api/v1";

/** The server's `{ error: { code, message } }` plus the HTTP status. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** Seconds from `Retry-After` (login throttle), when sent. */
    public retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

function isErrorBody(body: unknown): body is ApiErrorBody {
  if (typeof body !== "object" || body === null || !("error" in body)) return false;
  const e = (body as { error: unknown }).error;
  return typeof e === "object" && e !== null && typeof (e as { code?: unknown }).code === "string" && typeof (e as { message?: unknown }).message === "string";
}

/** Builds an `ApiError` from a failed response's status and parsed body (`undefined` when it wasn't JSON). */
export function parseApiError(status: number, body: unknown, statusText = "", retryAfter?: string | null): ApiError {
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  const wait = Number.isFinite(seconds) ? seconds : undefined;
  if (isErrorBody(body)) return new ApiError(status, body.error.code, body.error.message, wait);
  return new ApiError(status, status >= 500 ? "internal" : "unknown", statusText || `Request failed (${status})`, wait);
}

/** Only same-site absolute paths are safe to follow after login. */
export function safeNext(next: unknown, fallback = "/"): string {
  return isSafePath(next) ? next : fallback;
}

export interface LocationLike {
  pathname: string;
  search?: string;
  hash?: string;
}

/** `/login?next=<where you were>`; the login page itself and `/` carry no `next`. */
export function loginUrl(location: LocationLike): string {
  const here = location.pathname + (location.search ?? "") + (location.hash ?? "");
  if (location.pathname === "/login" || here === "/") return "/login";
  return `/login?next=${encodeURIComponent(here)}`;
}

type Query = Record<string, string | number | boolean | undefined | null>;

export function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) params.set(k, String(v));
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/** `rel="next"` target of a `Link` header, if any. */
export function nextPageOf(link: string | null): number | null {
  const m = link?.match(/<([^>]+)>;\s*rel="next"/);
  if (!m?.[1]) return null;
  const page = Number(new URL(m[1], "http://x").searchParams.get("page"));
  return Number.isInteger(page) && page > 0 ? page : null;
}

type UnauthorizedListener = (error: ApiError) => void;
const listeners = new Set<UnauthorizedListener>();

/** Called for every 401 from a request that isn't itself a sign-in attempt. Returns an unsubscribe function. */
export function onUnauthorized(fn: UnauthorizedListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Content type for raw-byte bodies; JSON bodies always send application/json. */
  contentType?: string;
  signal?: AbortSignal;
  /** Don't treat a 401 as "session expired" (the sign-in call itself). */
  noRedirect?: boolean;
}

export interface Page<T> {
  items: T[];
  nextPage: number | null;
}

async function send(method: string, path: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    if (opts.body instanceof Uint8Array) {
      // Raw bytes (release asset uploads): sent as-is, no JSON content type.
      body = new Blob([opts.body as BlobPart]);
      const type = opts.contentType;
      if (type) headers["Content-Type"] = type;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
  }
  const res = await fetch(BASE + withQuery(path, opts.query), { method, headers, body, credentials: "same-origin", signal: opts.signal });
  if (res.ok) return res;
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = undefined;
  }
  const err = parseApiError(res.status, parsed, res.statusText, res.headers.get("Retry-After"));
  if (err.status === 401 && !opts.noRedirect) for (const fn of listeners) fn(err);
  throw err;
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await send(method, path, opts);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>("GET", path, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("POST", path, { ...opts, body }),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PUT", path, { ...opts, body }),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PATCH", path, { ...opts, body }),
  delete: <T = void>(path: string, opts?: RequestOptions) => request<T>("DELETE", path, opts),
  /** A response body as bytes (the raw file endpoint). */
  async bytes(path: string, opts: RequestOptions = {}): Promise<Uint8Array> {
    const res = await send("GET", path, opts);
    return new Uint8Array(await res.arrayBuffer());
  },
  /** A listing with its `Link: rel="next"` page. */
  async page<T>(path: string, opts: RequestOptions = {}): Promise<Page<T>> {
    const res = await send("GET", path, opts);
    return { items: (await res.json()) as T[], nextPage: nextPageOf(res.headers.get("Link")) };
  },
};

/** Repo-scoped path: `repoPath("acme", "hello", "/issues")` -> `/repos/acme/hello/issues`. */
export function repoPath(owner: string, repo: string, rest = ""): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${rest}`;
}
