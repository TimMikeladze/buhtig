/** Check if a URL is safe to use in an img src or link href on the same origin. */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  // Only allow relative paths and same-origin URLs
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  if (url.startsWith("http://") || url.startsWith("https://")) {
    try {
      const parsed = new URL(url);
      return parsed.origin === window.location.origin;
    } catch {
      return false;
    }
  }
  return false;
}

/** Transform URLs in markdown: drop unsafe external URLs. */
export function urlTransform(url: string): string | undefined {
  return isSafeUrl(url) ? url : undefined;
}
