import { expect, test } from "bun:test";
import { isSafeUrl, urlTransform } from "./url-safety";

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
