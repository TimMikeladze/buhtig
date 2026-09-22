/** Talks to api.github.com for gh mode: one token, mapped errors, a small TTL cache. */

export type Query = Record<string, string | number | undefined>;

export class GhError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "GhError";
  }
}

export interface GhJson<T> {
  body: T;
  /** GitHub's `Link` header, forwarded to the UI (same format buhtig paginates with). */
  link: string | null;
}

export interface GhRaw {
  bytes: Uint8Array;
  etag: string | null;
  contentType: string;
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 200;

function codeFor(status: number): string {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 422) return "invalid";
  return status >= 500 ? "internal" : "unknown";
}

function messageOf(status: number, body: unknown): string {
  const m = (body as { message?: unknown } | null)?.message;
  if (typeof m === "string" && m) return m;
  return `GitHub API request failed (${status})`;
}

function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") params.set(k, String(v));
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export class GhClient {
  private cache = new Map<string, { at: number; body: unknown }>();
  private inflight = new Map<string, Promise<unknown>>();

  constructor(
    private token: string,
    private api = "https://api.github.com",
    private fetcher: Fetcher = fetch,
  ) {}

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "buhtig",
      ...extra,
    };
  }

  private async fail(res: Response): Promise<never> {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    throw new GhError(res.status, codeFor(res.status), messageOf(res.status, body));
  }

  async json<T>(path: string, opts: { method?: string; query?: Query; body?: unknown } = {}): Promise<GhJson<T>> {
    const url = this.api + withQuery(path, opts.query);
    const init: RequestInit = { method: opts.method ?? "GET", headers: this.headers() };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    const res = await this.fetcher(url, init);
    if (!res.ok) await this.fail(res);
    if (res.status === 204) return { body: undefined as T, link: null };
    return { body: (await res.json()) as T, link: res.headers.get("Link") };
  }

  /** Raw blob bytes (`Accept: application/vnd.github.raw`), for the raw file endpoint. */
  async raw(path: string, query?: Query): Promise<GhRaw> {
    const res = await this.fetcher(this.api + withQuery(path, query), { headers: this.headers({ Accept: "application/vnd.github.raw" }) });
    if (!res.ok) await this.fail(res);
    return { bytes: new Uint8Array(await res.arrayBuffer()), etag: res.headers.get("ETag"), contentType: res.headers.get("Content-Type") ?? "application/octet-stream" };
  }

  /** Cached GET (30s): keeps the extra lookups gh mode needs — /user, repo details, ref name lists — off the wire. */
  async cachedGet<T>(path: string, query?: Query): Promise<T> {
    const key = withQuery(path, query);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.body as T;
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const p = this.json<T>(path, { query })
      .then((r) => {
        this.cache.set(key, { at: Date.now(), body: r.body });
        if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
        return r.body;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}

/** The token for gh mode: `--token`, then `$GH_TOKEN`/`$GITHUB_TOKEN`, then `gh auth token`. */
export async function resolveGhToken(flag?: string): Promise<string> {
  if (flag) return flag;
  const env = Bun.env.GH_TOKEN ?? Bun.env.GITHUB_TOKEN;
  if (env) return env;
  const proc = Bun.spawnSync(["gh", "auth", "token"], { stdout: "pipe", stderr: "pipe" });
  const out = proc.stdout.toString().trim();
  if (proc.exitCode === 0 && out) return out;
  throw new Error("no GitHub token: pass --token, set $GH_TOKEN, or run `gh auth login` first");
}
