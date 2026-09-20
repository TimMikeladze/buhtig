import { describe, expect, test } from "bun:test";
import { publicOrigin } from "../src/auth/origin.ts";
import { featureEnabled } from "../src/config.ts";

const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe("publicOrigin", () => {
  test("uses the request's own origin when the server is not behind a proxy", () => {
    expect(publicOrigin(req("http://127.0.0.1:7070/api/v1/user"), false)).toBe("http://127.0.0.1:7070");
    // Forwarded headers are ignored: anyone can send them.
    expect(publicOrigin(req("http://127.0.0.1:7070/x", { "x-forwarded-proto": "https", "x-forwarded-host": "evil.test" }), false)).toBe(
      "http://127.0.0.1:7070",
    );
  });

  test("follows the forwarded protocol and host when the proxy is trusted", () => {
    // Fly terminates TLS: the browser is on https, the request arrives as http.
    expect(publicOrigin(req("http://buhtig.internal/x", { "x-forwarded-proto": "https", "x-forwarded-host": "buhtig.fly.dev" }), true)).toBe(
      "https://buhtig.fly.dev",
    );
    expect(publicOrigin(req("http://host/x", { "x-forwarded-proto": "https, http" }), true)).toBe("https://host");
    expect(publicOrigin(req("http://host/x", { "x-forwarded-proto": "gopher" }), true)).toBe("http://host");
  });
});

describe("featureEnabled", () => {
  test("only an explicit off switches a feature off", () => {
    for (const off of ["0", "off", "false", "no", "OFF"]) expect(featureEnabled(off)).toBe(false);
    for (const on of [undefined, "", "1", "on", "true", "yes"]) expect(featureEnabled(on)).toBe(true);
  });
});
