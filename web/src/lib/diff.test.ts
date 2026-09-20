import { describe, expect, test } from "bun:test";
import { changeBar } from "./diff.ts";

describe("changeBar", () => {
  test("no change is five empty squares", () => {
    expect(changeBar(0, 0)).toEqual(["none", "none", "none", "none", "none"]);
  });

  test("always five squares, at least one for each side present", () => {
    for (const [a, d] of [[3, 0], [9, 1], [12, 0], [1, 40], [200, 1], [0, 2]] as const) {
      const bar = changeBar(a, d);
      expect(bar).toHaveLength(5);
      if (a > 0) expect(bar).toContain("add");
      if (d > 0) expect(bar).toContain("del");
    }
  });

  test("additions come before deletions", () => {
    expect(changeBar(3, 0)).toEqual(["add", "none", "none", "none", "none"]);
    expect(changeBar(12, 0)).toEqual(["add", "add", "add", "add", "none"]);
    expect(changeBar(50, 50)).toEqual(["add", "add", "add", "del", "del"]);
  });
});
