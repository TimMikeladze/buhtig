import { describe, expect, test } from "bun:test";
import { canReview, compareHref, mergeStatus, parseCompareRange, protectionFor, pullState, reviewerStandings } from "./pulls.ts";
import type { BranchProtection, PullRequest, Review } from "./types.ts";

const pr = (over: Partial<PullRequest> = {}): PullRequest =>
  ({
    number: 2,
    title: "Add greeting",
    state: "open",
    merged: false,
    approvals: 0,
    changes_requested: 0,
    head: { ref: "feature/greeting", sha: "a" },
    base: { ref: "main", sha: "b" },
    mergeable_state: "clean",
    mergeable: true,
    ...over,
  }) as PullRequest;

const rule = (over: Partial<BranchProtection> = {}): BranchProtection => ({ id: 1, pattern: "main", block_force_push: true, block_deletion: true, require_pr: true, required_approvals: 1, require_codeowners: false, created_at: "", ...over });

describe("compare range", () => {
  test("splits on the first ...", () => {
    expect(parseCompareRange("main...fix/typo")).toEqual({ base: "main", head: "fix/typo" });
    expect(parseCompareRange("feature/a...feature/b")).toEqual({ base: "feature/a", head: "feature/b" });
  });
  test("rejects a missing side", () => {
    expect(parseCompareRange("main")).toBeNull();
    expect(parseCompareRange("main...")).toBeNull();
    expect(parseCompareRange("...x")).toBeNull();
  });
  test("href keeps slashes and encodes segments", () => {
    expect(compareHref("acme", "hello", "main", "fix/typo")).toBe("/acme/hello/compare/main...fix/typo");
    expect(compareHref("acme", "hello", "a b", "c#d")).toBe("/acme/hello/compare/a%20b...c%23d");
  });
});

describe("pull state", () => {
  test("merged wins over closed", () => {
    expect(pullState({ state: "closed", merged: true })).toBe("merged");
    expect(pullState({ state: "closed", merged: false })).toBe("closed");
    expect(pullState({ state: "open", merged: false })).toBe("open");
  });
});

describe("merge status", () => {
  test("clean with a satisfied rule is ready", () => {
    const s = mergeStatus(pr({ approvals: 1 }), [rule()]);
    expect(s.ready).toBe(true);
    expect(s.checks.find((c) => c.id === "approvals")).toMatchObject({ detail: "1 of 1 required", tone: "ok" });
  });
  test("missing approvals block", () => {
    const s = mergeStatus(pr(), [rule({ required_approvals: 2 })]);
    expect(s.ready).toBe(false);
    expect(s.checks.find((c) => c.id === "approvals")?.tone).toBe("error");
  });
  test("conflicts block and name the files", () => {
    const s = mergeStatus(pr({ mergeable_state: "conflict", mergeable: false, conflicting_files: ["a.ts"] }), undefined);
    expect(s.ready).toBe(false);
    expect(s.headline).toContain("conflicts");
    expect(s.checks[0]!.detail).toContain("a.ts");
  });
  test("no rules at all means nothing is required", () => {
    const s = mergeStatus(pr(), []);
    expect(s.tone).toBe("ok");
    expect(s.headline).toBe("This branch can be merged");
    expect(s.checks.find((c) => c.id === "approvals")?.detail).toBe("none required");
  });
  test("unreadable protections leave approvals unknown, not satisfied", () => {
    const s = mergeStatus(pr(), undefined);
    expect(s.ready).toBe(true);
    expect(s.tone).toBe("warn");
    expect(s.headline).not.toBe("This branch can be merged");
    expect(s.checks.find((c) => c.id === "approvals")).toMatchObject({ detail: "checked when merging", tone: "warn" });
  });
  test("outstanding change requests soften the headline", () => {
    const s = mergeStatus(pr({ changes_requested: 1 }), []);
    expect(s.tone).toBe("warn");
    expect(s.headline).toContain("Changes were requested");
  });
  test("protectionFor picks the strictest match", () => {
    expect(protectionFor([rule({ pattern: "*", required_approvals: 2 }), rule({ required_approvals: 1 })], "main")?.required).toBe(2);
    expect(protectionFor([rule({ pattern: "release" })], "main")).toBeNull();
  });
});

describe("reviews", () => {
  const r = (user: string, state: Review["state"]): Review => ({ id: 0, pull_number: 2, user: { id: "1", username: user }, state, body: "", commit_sha: "", submitted_at: "" });
  test("latest approval or change request stands; comments do not override", () => {
    expect(reviewerStandings([r("ana", "CHANGES_REQUESTED"), r("ben", "COMMENTED"), r("ana", "APPROVED"), r("ana", "COMMENTED")])).toEqual([
      { username: "ana", state: "approved" },
      { username: "ben", state: "commented" },
    ]);
  });
  test("who may review", () => {
    expect(canReview("APPROVE", "write", false)).toBe(true);
    expect(canReview("APPROVE", "write", true)).toBe(false);
    expect(canReview("APPROVE", "read", false)).toBe(false);
    expect(canReview("COMMENT", "read", true)).toBe(true);
    expect(canReview("COMMENT", undefined, false)).toBe(false);
  });
});
