import { describe, expect, test } from "bun:test";
import { pickActive } from "./toolbar.ts";

describe("pickActive", () => {
  test("nothing scrolled away: no toolbar", () => {
    expect(pickActive(new Map([["repo", { depth: 0, offscreen: false }]]))).toBeNull();
    expect(pickActive(new Map())).toBeNull();
  });
  test("repo header gone, PR header still visible: the repo bar", () => {
    const m = new Map([["repo", { depth: 0, offscreen: true }], ["pr", { depth: 1, offscreen: false }]]);
    expect(pickActive(m)).toBe("repo");
  });
  test("both gone: the deeper PR bar wins", () => {
    const m = new Map([["pr", { depth: 1, offscreen: true }], ["repo", { depth: 0, offscreen: true }]]);
    expect(pickActive(m)).toBe("pr");
  });
  test("siblings at the same depth: the later one", () => {
    const m = new Map([["a", { depth: 1, offscreen: true }], ["b", { depth: 1, offscreen: true }]]);
    expect(pickActive(m)).toBe("b");
  });
});
