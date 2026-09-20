import { describe, expect, test } from "bun:test";
import { assignableUsers, canEditText, isHexColor, issueCountLabel, issueSearch, labelHex, labelNames, labelStyle, parseIssueSearch, presetColor, toggle } from "./issues.ts";

describe("issue search", () => {
  test("parses only known values", () => {
    expect(parseIssueSearch({ state: "closed", labels: "bug,ui", assignee: "ana", x: 1 })).toEqual({ state: "closed", labels: "bug,ui", assignee: "ana" });
    expect(parseIssueSearch({ state: "weird", labels: 3 })).toEqual({ state: undefined, labels: undefined, assignee: undefined });
  });
  test("open state and empty filters are omitted", () => {
    expect(issueSearch("open", [], undefined)).toEqual({ state: undefined, labels: undefined, assignee: undefined });
    expect(issueSearch("closed", ["a", "b"], "ben")).toEqual({ state: "closed", labels: "a,b", assignee: "ben" });
  });
  test("labelNames splits and trims", () => {
    expect(labelNames(" a, b ,,c")).toEqual(["a", "b", "c"]);
    expect(labelNames(undefined)).toEqual([]);
  });
  test("toggle adds and removes", () => {
    expect(toggle(["a"], "b")).toEqual(["a", "b"]);
    expect(toggle(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("labels", () => {
  test("hex handling", () => {
    expect(labelHex("ededed")).toBe("#ededed");
    expect(labelHex("#ABCDEF")).toBe("#ABCDEF");
    expect(labelHex("nope")).toBe("#8d877a");
    expect(isHexColor("#12ab34")).toBe(true);
    expect(isHexColor("12ab3")).toBe(false);
  });
  test("style mixes toward theme text", () => {
    expect(labelStyle("ff0000").color).toContain("#ff0000");
    expect(labelStyle("ff0000").color).toContain("var(--tx)");
  });
  test("presets cycle", () => {
    expect(presetColor(0)).toBe(presetColor(8));
  });
});

describe("people and permissions", () => {
  test("assignableUsers dedupes and sorts", () => {
    const u = (id: string, username: string) => ({ id, username });
    expect(assignableUsers([u("2", "ben"), u("1", "ana")], undefined, [u("2", "ben")]).map((x) => x.username)).toEqual(["ana", "ben"]);
  });
  test("author or writer can edit", () => {
    expect(canEditText("ana", "ana", "read")).toBe(true);
    expect(canEditText("ben", "ana", "read")).toBe(false);
    expect(canEditText("ben", "ana", "write")).toBe(true);
  });
  test("count cap", () => {
    expect(issueCountLabel(3)).toBe("3");
    expect(issueCountLabel(100)).toBe("100+");
  });
});
