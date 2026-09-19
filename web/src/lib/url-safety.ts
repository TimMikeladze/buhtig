// Control characters (browsers strip tabs/newlines inside URLs) and backslashes (read as `/`).
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\\]/;

function currentOrigin(): string {
  return globalThis.location?.origin ?? "http://localhost";
}

function resolvesTo(url: string, origin: string): boolean {
  try {
    return new URL(url, origin).origin === origin;
  } catch {
    return false;
  }
}

/** A same-site absolute path (`/x?y#z`): the only kind of `?next=` we follow. */
export function isSafePath(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || FORBIDDEN.test(path)) return false;
  return resolvesTo(path, "http://buhtig.invalid");
}

/** A URL that may go in a link href or img src: a same-site path or an absolute URL on this origin. */
export function isSafeUrl(url: unknown, origin: string = currentOrigin()): boolean {
  if (typeof url !== "string" || FORBIDDEN.test(url)) return false;
  if (url.startsWith("/")) return !url.startsWith("//") && resolvesTo(url, origin);
  return /^https?:\/\//i.test(url) && resolvesTo(url, origin);
}

/** Transform URLs in markdown: drop unsafe external URLs. */
export function urlTransform(url: string): string | undefined {
  return isSafeUrl(url) ? url : undefined;
}
