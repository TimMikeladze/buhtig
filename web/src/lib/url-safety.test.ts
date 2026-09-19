import { expect, test } from "bun:test";
import { isSafePath, isSafeUrl, urlTransform } from "./url-safety";

test("isSafeUrl allows relative paths", () => {
  expect(isSafeUrl("/")).toBe(true);
  expect(isSafeUrl("/login")).toBe(true);
  expect(isSafeUrl("/orgs/acme/settings")).toBe(true);
  expect(isSafeUrl("/repos/acme/hello/blob/main/README.md")).toBe(true);
});

test("isSafeUrl rejects protocol-relative URLs", () => {
  expect(isSafeUrl("//example.com")).toBe(false);
  expect(isSafeUrl("///path")).toBe(false);
});

test("isSafeUrl rejects external absolute URLs", () => {
  expect(isSafeUrl("http://example.com")).toBe(false);
  expect(isSafeUrl("https://example.com")).toBe(false);
});

test("isSafeUrl rejects dangerous protocol URLs", () => {
  expect(isSafeUrl("javascript:alert('xss')")).toBe(false);
  expect(isSafeUrl("data:text/html,<script>alert('xss')</script>")).toBe(false);
});

test("isSafeUrl rejects backslash and control-character tricks", () => {
  expect(isSafeUrl("/\\evil.com/x")).toBe(false);
  expect(isSafeUrl("/\\/evil.com")).toBe(false);
  expect(isSafeUrl("/\t/evil.com")).toBe(false);
  expect(isSafeUrl("/\n/evil.com")).toBe(false);
  expect(isSafeUrl("/\r/evil.com")).toBe(false);
  expect(isSafeUrl("java\tscript:alert(1)")).toBe(false);
  expect(isSafeUrl("https:\\\\evil.com")).toBe(false);
});

test("isSafeUrl accepts absolute URLs on the given origin only", () => {
  expect(isSafeUrl("https://bunhub.test/acme/hello", "https://bunhub.test")).toBe(true);
  expect(isSafeUrl("https://bunhub.test.evil.com/x", "https://bunhub.test")).toBe(false);
  expect(isSafeUrl("http://bunhub.test/x", "https://bunhub.test")).toBe(false);
});

test("isSafePath only allows same-site absolute paths", () => {
  expect(isSafePath("/")).toBe(true);
  expect(isSafePath("/acme/hello?x=1#y")).toBe(true);
  expect(isSafePath("//evil.com")).toBe(false);
  expect(isSafePath("/\\evil.com/x")).toBe(false);
  expect(isSafePath("/\t/evil.com")).toBe(false);
  expect(isSafePath("https://evil.com")).toBe(false);
  expect(isSafePath("evil")).toBe(false);
  expect(isSafePath(undefined)).toBe(false);
});

test("isSafeUrl rejects non-string inputs", () => {
  expect(isSafeUrl(null)).toBe(false);
  expect(isSafeUrl(undefined)).toBe(false);
  expect(isSafeUrl(123)).toBe(false);
  expect(isSafeUrl({})).toBe(false);
  expect(isSafeUrl([])).toBe(false);
});

test("urlTransform passes through safe URLs", () => {
  expect(urlTransform("/repo")).toBe("/repo");
  expect(urlTransform("/")).toBe("/");
});

test("urlTransform returns undefined for unsafe URLs", () => {
  expect(urlTransform("http://example.com")).toBeUndefined();
  expect(urlTransform("//example.com")).toBeUndefined();
  expect(urlTransform("javascript:alert('xss')")).toBeUndefined();
});
