/**
 * The origin a browser actually used, which is not `request.url` when a TLS-terminating proxy
 * (Fly, nginx, Cloudflare) forwards plain HTTP to the server: the request arrives as
 * `http://host/...` while the browser sends `Origin: https://host`. Both the CSRF check and Better
 * Auth's trusted-origin check compare against this, so they must agree with the browser.
 *
 * Forwarded headers are believed only when the operator set `BUHTIG_TRUST_PROXY=1`; anyone can send them.
 */
export function publicOrigin(request: Request, trustProxy: boolean | undefined): string {
  const url = new URL(request.url);
  let protocol = url.protocol;
  let host = url.host;
  if (trustProxy) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    if (proto === "http" || proto === "https") protocol = `${proto}:`;
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    if (forwardedHost && /^[A-Za-z0-9.\-:\[\]]{1,255}$/.test(forwardedHost)) host = forwardedHost;
  }
  return `${protocol}//${host}`;
}
