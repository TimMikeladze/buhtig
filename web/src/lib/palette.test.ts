import { describe, expect, test } from "bun:test";
import { jumpTarget, matchScore, rank, repoFromPath } from "./palette.ts";

describe("repoFromPath", () => {
  test("repo pages give owner and repo", () => {
    expect(repoFromPath("/acme/hello")).toEqual({ owner: "acme", repo: "hello" });
    expect(repoFromPath("/acme/hello/pull/2/files")).toEqual({ owner: "acme", repo: "hello" });
  });
  test("app pages and owner pages are not repos", () => {
    expect(repoFromPath("/")).toBeNull();
    expect(repoFromPath("/acme")).toBeNull();
    expect(repoFromPath("/orgs/acme/settings")).toBeNull();
    expect(repoFromPath("/settings/tokens")).toBeNull();
  });
});

describe("matching", () => {
  test("prefix > word start > substring > subsequence > none", () => {
    const prefix = matchScore("hello", "he");
    const word = matchScore("acme/hello", "he");
    const sub = matchScore("ahello", "he");
    const seq = matchScore("h-x-e", "he");
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(seq);
    expect(seq).toBeGreaterThan(0);
    expect(matchScore("abc", "zz")).toBe(-1);
  });
  test("rank drops misses, keeps order for ties and for an empty query", () => {
    const items = ["Pull requests", "Issues", "New issue", "Actions"];
    expect(rank(items, "iss", (s) => s)).toEqual(["Issues", "New issue"]);
    expect(rank(items, "", (s) => s)).toEqual(items);
    expect(rank(["hello-world", "hello"], "hel", (s) => s)).toEqual(["hello", "hello-world"]);
  });
});

describe("jumpTarget", () => {
  test("owner/repo and bare names jump", () => {
    expect(jumpTarget("acme/hello")).toBe("/acme/hello");
    expect(jumpTarget("/ana/")).toBe("/ana");
  });
  test("searches and deep paths don't", () => {
    expect(jumpTarget("excited mode")).toBeNull();
    expect(jumpTarget("a/b/c")).toBeNull();
    expect(jumpTarget("")).toBeNull();
  });
});
