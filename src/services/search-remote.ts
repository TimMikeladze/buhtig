import type { Database } from "bun:sqlite";
import { getRemote } from "./mirrors.ts";
import type { ParsedQuery } from "./search.ts";
import { ServiceError } from "./errors.ts";
import { deliverPinned, resolveWebhookTarget } from "./webhook-url.ts";

/**
 * The GitHub.com side of search (design: docs/search-spec.md): buhtig as a GitHub client.
 * One token from the mirrors' `remotes` table, nothing else about this instance or its users
 * sent — exactly GitHub's documented headers plus `Authorization`.
 */

interface RemoteRow {
  name: string;
  base_url: string;
  token: string | null;
}

/** The first GitHub remote with a token. Tokens are sealed at rest, so it goes through `getRemote`, which opens them. */
export function githubRemote(db: Database): RemoteRow | null {
  const row = db.query<{ name: string }, []>("SELECT name FROM remotes WHERE kind = 'github' AND token IS NOT NULL ORDER BY id LIMIT 1").get();
  return row ? getRemote(db, row.name) : null;
}

export interface RemoteResults {
  repositories: { source: "github"; full_name: string; description: string; html_url: string; stars: number; visibility: string }[];
  issues: { source: "github"; repo: string; number: number; title: string; state: string; html_url: string }[];
  code: { source: "github"; repository: string; path: string; html_url: string; fragment: string }[];
  users: { source: "github"; name: string; kind: "user" | "org"; html_url: string }[];
  /** False when no remote or the rate limit is spent. */
  available?: boolean;
  limited: boolean;
  error?: string;
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; body: RemoteResults }>();
/** Remaining search requests in GitHub's window, when we know it; null before the first call. */
let rateRemaining: number | null = null;

export function remoteAvailable(): boolean {
  return rateRemaining === null || rateRemaining > 10;
}

interface GhSearchRepo {
  full_name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  private: boolean;
}
interface GhSearchIssue {
  repository_url: string;
  number: number;
  title: string;
  state: string;
  html_url: string;
  pull_request?: unknown;
}
interface GhSearchCode {
  repository: { full_name: string; html_url: string };
  path: string;
  html_url: string;
  text_matches?: { fragment: string }[];
}
interface GhSearchUser {
  login: string;
  html_url: string;
  type: string;
}

async function ghSearch<T>(remote: RemoteRow, kind: string, q: string): Promise<{ items: T[]; ok: boolean; error?: string }> {
  const url = `${remote.base_url.replace(/\/$/, "")}/search/${kind}?${new URLSearchParams({ q, per_page: "10" })}`;
  try {
    // GitHub requires a User-Agent; "buhtig" says nothing about who is asking beyond the token.
    const target = await resolveWebhookTarget(url);
    const res = await deliverPinned(target, { Authorization: `Bearer ${remote.token}`, Accept: "application/vnd.github+json", "User-Agent": "buhtig" }, "", { method: "GET", timeoutMs: 10_000 });
    const remaining = Number(res.headers.get("x-ratelimit-remaining"));
    if (Number.isFinite(remaining)) rateRemaining = remaining;
    if (!res.ok) return { items: [], ok: false, error: `GitHub /search/${kind} failed (${res.status})` };
    const body = (await res.json()) as { items: T[] };
    return { items: body.items ?? [], ok: true };
  } catch (err) {
    return { items: [], ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Strips local-only qualifiers and maps `repo:owner/name` through unchanged for GitHub. */
function ghQueryString(parsed: ParsedQuery, extra: string[]): string {
  return [...parsed.match.replace(/"/g, "").split(/\s+/).filter(Boolean), ...extra].join(" ");
}

/** Authorized instance search, cached 60 s per query; network failures are returned with the results. */
export async function remoteSearch(db: Database, raw: string, parsed: ParsedQuery, allowInstanceCredentials = false): Promise<RemoteResults> {
  if (!allowInstanceCredentials) throw new ServiceError("forbidden", "Admin access required to search with instance credentials");
  const remote = githubRemote(db);
  if (!remote) return { repositories: [], issues: [], code: [], users: [], limited: false, available: false, error: "no github remote" };
  const key = `v1:${raw}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.body;
  if (!remoteAvailable()) {
    return { repositories: [], issues: [], code: [], users: [], limited: true, available: false, error: "GitHub rate limit low; showing local results" };
  }

  const extras: string[] = [];
  if (parsed.repo) extras.push(`repo:${parsed.repo.owner}/${parsed.repo.name}`);
  if (parsed.state) extras.push(`state:${parsed.state}`);
  if (parsed.label) extras.push(`label:${parsed.label}`);
  if (parsed.author) extras.push(`author:${parsed.author}`);
  if (parsed.language) extras.push(`language:${parsed.language}`);
  const q = ghQueryString(parsed, extras);
  const kind = parsed.type;

  const empty: RemoteResults = { repositories: [], issues: [], code: [], users: [], limited: false };
  const out: RemoteResults = { ...empty };
  const jobs: Promise<void>[] = [];
  if (!kind || kind === "repository" || kind === "repo") {
    jobs.push(
      ghSearch<GhSearchRepo>(remote, "repositories", q).then((r) => {
        out.repositories = r.items.map((i) => ({ source: "github", full_name: i.full_name, description: i.description ?? "", html_url: i.html_url, stars: i.stargazers_count, visibility: i.private ? "private" : "public" }));
        if (r.error) out.error = r.error;
      }),
    );
  }
  if (!kind || kind === "issue" || kind === "pull" || kind === "pr") {
    jobs.push(
      ghSearch<GhSearchIssue>(remote, "issues", q).then((r) => {
        out.issues = r.items.map((i) => ({
          source: "github",
          repo: i.repository_url.replace(/^.*\/repos\//, ""),
          number: i.number,
          title: i.title,
          state: i.pull_request ? (i.state === "closed" ? "merged" : i.state) : i.state,
          html_url: i.html_url,
        }));
        if (r.error) out.error = r.error;
      }),
    );
  }
  if (!kind || kind === "code") {
    jobs.push(
      ghSearch<GhSearchCode>(remote, "code", q + (parsed.path ? ` path:${parsed.path}` : "")).then((r) => {
        out.code = r.items.map((i) => ({ source: "github", repository: i.repository.full_name, path: i.path, html_url: i.html_url, fragment: i.text_matches?.[0]?.fragment?.trim() ?? "" }));
        if (r.error) out.error = r.error;
      }),
    );
  }
  if (!kind || kind === "user" || kind === "org") {
    jobs.push(
      ghSearch<GhSearchUser>(remote, "users", q).then((r) => {
        out.users = r.items.map((i) => ({ source: "github", name: i.login, kind: i.type === "Organization" ? "org" : "user", html_url: i.html_url }));
        if (r.error) out.error = r.error;
      }),
    );
  }
  await Promise.all(jobs);
  cache.set(key, { at: Date.now(), body: out });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return out;
}

export function remoteSearchStatus(): { available: boolean; rateRemaining: number | null } {
  return { available: remoteAvailable(), rateRemaining };
}
