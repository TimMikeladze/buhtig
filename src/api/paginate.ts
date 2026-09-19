import type { Context } from "hono";

export const DEFAULT_PER_PAGE = 30;
export const MAX_PER_PAGE = 100;

function intParam(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) && n >= 1 ? n : fallback;
}

/** `?page` / `?per_page` with defaults and the per-page cap applied. */
export function pageParams(c: Context): { page: number; perPage: number } {
  const perPage = Math.min(intParam(c.req.query("per_page"), DEFAULT_PER_PAGE), MAX_PER_PAGE);
  return { page: intParam(c.req.query("page"), 1), perPage };
}

/** Sets `Link` for a listing paged by the database or git, where the total is unknown: only `next` (when `hasNext`), `prev` and `first`. */
export function setPageLinks(c: Context, page: number, perPage: number, hasNext: boolean): void {
  const link = (target: number, rel: string): string => {
    const url = new URL(c.req.url);
    url.searchParams.set("page", String(target));
    url.searchParams.set("per_page", String(perPage));
    return `<${url.toString()}>; rel="${rel}"`;
  };
  const links: string[] = [];
  if (hasNext) links.push(link(page + 1, "next"));
  if (page > 1) links.push(link(page - 1, "prev"), link(1, "first"));
  if (links.length) c.header("Link", links.join(", "));
}

/** Returns one page of `items` per `?page` / `?per_page` and sets the `Link` header (next, prev, first, last). */
export function paginate<T>(c: Context, items: T[]): T[] {
  const perPage = Math.min(intParam(c.req.query("per_page"), DEFAULT_PER_PAGE), MAX_PER_PAGE);
  const page = intParam(c.req.query("page"), 1);
  const last = Math.max(1, Math.ceil(items.length / perPage));
  const link = (target: number, rel: string): string => {
    const url = new URL(c.req.url);
    url.searchParams.set("page", String(target));
    url.searchParams.set("per_page", String(perPage));
    return `<${url.toString()}>; rel="${rel}"`;
  };
  const links: string[] = [];
  if (page < last) links.push(link(page + 1, "next"), link(last, "last"));
  if (page > 1) links.push(link(page - 1, "prev"), link(1, "first"));
  if (links.length) c.header("Link", links.join(", "));
  return items.slice((page - 1) * perPage, page * perPage);
}
