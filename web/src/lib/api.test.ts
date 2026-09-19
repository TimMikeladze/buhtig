import { describe, expect, test } from "bun:test";
import { ApiError, loginUrl, nextPageOf, parseApiError, repoPath, safeNext, withQuery } from "./api.ts";

describe("parseApiError", () => {
  test("keeps the server's code and message", () => {
    const err = parseApiError(404, { error: { code: "not_found", message: "Repo not found" } });
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
    expect(err.code).toBe("not_found");
    expect(err.message).toBe("Repo not found");
    expect(err.isNotFound).toBe(true);
    expect(err.isUnauthorized).toBe(false);
  });

  test("falls back when the body is not the error shape", () => {
    expect(parseApiError(502, undefined, "Bad Gateway")).toMatchObject({ status: 502, code: "internal", message: "Bad Gateway" });
    expect(parseApiError(400, { error: "nope" })).toMatchObject({ code: "unknown", message: "Request failed (400)" });
    expect(parseApiError(400, null)).toMatchObject({ code: "unknown" });
  });

  test("reads Retry-After seconds", () => {
    expect(parseApiError(429, { error: { code: "rate_limited", message: "slow down" } }, "", "42").retryAfter).toBe(42);
    expect(parseApiError(429, undefined, "", "soon").retryAfter).toBeUndefined();
    expect(parseApiError(401, undefined).isUnauthorized).toBe(true);
  });
});

describe("loginUrl", () => {
  test("carries the page you were on", () => {
    expect(loginUrl({ pathname: "/acme/hello/issues", search: "?state=closed", hash: "#x" })).toBe(
      "/login?next=" + encodeURIComponent("/acme/hello/issues?state=closed#x"),
    );
  });

  test("has no next for the login page or the dashboard", () => {
    expect(loginUrl({ pathname: "/login", search: "?next=%2Fx" })).toBe("/login");
    expect(loginUrl({ pathname: "/" })).toBe("/login");
  });
});

describe("safeNext", () => {
  test("accepts same-site paths only", () => {
    expect(safeNext("/acme/hello?x=1")).toBe("/acme/hello?x=1");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext(undefined, "/home")).toBe("/home");
    expect(safeNext("/\t/evil.example")).toBe("/");
    expect(safeNext("/\n/evil.example")).toBe("/");
    expect(safeNext("/a\\b")).toBe("/");
    expect(safeNext("javascript:alert(1)")).toBe("/");
  });
});

describe("request helpers", () => {
  test("withQuery skips empty values", () => {
    expect(withQuery("/x", { a: 1, b: undefined, c: "y z", d: null })).toBe("/x?a=1&c=y+z");
    expect(withQuery("/x", {})).toBe("/x");
  });

  test("nextPageOf reads the Link header", () => {
    const link = '<http://h/api/v1/x?page=3&per_page=30>; rel="next", <http://h/api/v1/x?page=1>; rel="first"';
    expect(nextPageOf(link)).toBe(3);
    expect(nextPageOf('<http://h/x?page=1>; rel="first"')).toBeNull();
    expect(nextPageOf(null)).toBeNull();
  });

  test("repoPath encodes segments", () => {
    expect(repoPath("acme", "hello", "/issues")).toBe("/repos/acme/hello/issues");
  });
});
