import { describe, expect, test } from "bun:test";
import {
  blobHref, breadcrumbs, commitHref, encodePath, findReadme, formatBytes, groupByDay, lineHash, looksBinary, matchesBranch, parseLineHash,
  parentPath, rawUrl, resolveRefPath, sortEntries, splitMessage, splitPath, treeHref,
} from "./repo-paths.ts";

describe("resolveRefPath", () => {
  const refs = ["main", "feature/greeting", "feature", "v0.1.0"];

  test("plain ref and path", () => {
    expect(resolveRefPath(["main", "src", "a.ts"], refs)).toEqual({ ref: "main", path: "src/a.ts" });
    expect(resolveRefPath(["main"], refs)).toEqual({ ref: "main", path: "" });
  });

  test("the longest prefix naming a ref wins", () => {
    expect(resolveRefPath(["feature", "greeting", "src"], refs)).toEqual({ ref: "feature/greeting", path: "src" });
    expect(resolveRefPath(["feature", "other.txt"], refs)).toEqual({ ref: "feature", path: "other.txt" });
  });

  test("an unknown ref falls back to the first segment (a sha)", () => {
    expect(resolveRefPath(["3fa9c21", "README.md"], refs)).toEqual({ ref: "3fa9c21", path: "README.md" });
  });

  test("nothing to resolve", () => {
    expect(resolveRefPath([], refs)).toBeNull();
  });
});

describe("paths", () => {
  test("encode and split", () => {
    expect(encodePath("a b/c#d")).toBe("a%20b/c%23d");
    expect(encodePath("")).toBe("");
    expect(splitPath("/a//b/")).toEqual(["a", "b"]);
  });

  test("breadcrumbs and parents", () => {
    expect(breadcrumbs("src/lib/a.ts")).toEqual([
      { name: "src", path: "src" },
      { name: "lib", path: "src/lib" },
      { name: "a.ts", path: "src/lib/a.ts" },
    ]);
    expect(breadcrumbs("")).toEqual([]);
    expect(parentPath("src/lib/a.ts")).toBe("src/lib");
    expect(parentPath("a.ts")).toBe("");
  });

  test("hrefs keep slashes in refs and encode the rest", () => {
    expect(treeHref("acme", "hello", "feature/greeting")).toBe("/acme/hello/tree/feature/greeting");
    expect(treeHref("acme", "hello", "main", "src/my dir")).toBe("/acme/hello/tree/main/src/my%20dir");
    expect(blobHref("acme", "hello", "main", "a b.md")).toBe("/acme/hello/blob/main/a%20b.md");
    expect(commitHref("acme", "hello", "abc123")).toBe("/acme/hello/commit/abc123");
    expect(rawUrl("acme", "hello", "main", "src/a.ts")).toBe("/api/v1/repos/acme/hello/raw/main/src/a.ts");
  });

  test("commit messages split into title and body", () => {
    expect(splitMessage("Add x\n\nWhy: because\n")).toEqual({ title: "Add x", body: "Why: because" });
    expect(splitMessage("Only a title\n")).toEqual({ title: "Only a title", body: "" });
  });
});

describe("listings", () => {
  const entries = [
    { name: "b.ts", type: "blob" },
    { name: "src", type: "tree" },
    { name: "README.md", type: "blob" },
    { name: "docs", type: "tree" },
  ];

  test("directories first, then by name", () => {
    expect(sortEntries(entries).map((e) => e.name)).toEqual(["docs", "src", "b.ts", "README.md"]);
  });

  test("README lookup prefers markdown and ignores directories", () => {
    expect(findReadme(entries)?.name).toBe("README.md");
    expect(findReadme([{ name: "readme", type: "tree" }, { name: "Readme.txt", type: "blob" }, { name: "readme", type: "blob" }])).toEqual({ name: "readme", type: "blob" });
    expect(findReadme([{ name: "index.ts", type: "blob" }])).toBeUndefined();
  });

  test("byte sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(612)).toBe("612 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(18 * 1024)).toBe("18 KB");
    expect(formatBytes(1.4 * 1024 * 1024)).toBe("1.4 MB");
    expect(formatBytes(null)).toBe("");
  });

  test("binary detection looks for a NUL in the head", () => {
    expect(looksBinary(new TextEncoder().encode("hello\n"))).toBe(false);
    expect(looksBinary(new Uint8Array([0x89, 0x50, 0, 0x47]))).toBe(true);
  });

  test("groups history by day", () => {
    const rows = [
      { at: "2026-09-18T12:00:00" },
      { at: "2026-09-18T09:00:00" },
      { at: "2026-09-13T09:00:00" },
    ];
    const groups = groupByDay(rows, (r) => r.at);
    expect(groups.map(([label, items]) => [label, items.length])).toEqual([["Sep 18, 2026", 2], ["Sep 13, 2026", 1]]);
  });
});

describe("matchesBranch", () => {
  test("names and globs", () => {
    expect(matchesBranch("main", "main")).toBe(true);
    expect(matchesBranch("release/*", "release/1.0")).toBe(true);
    expect(matchesBranch("release/*", "release/1/x")).toBe(false);
    expect(matchesBranch("release/**", "release/1/x")).toBe(true);
    expect(matchesBranch("v1.?", "v1.2")).toBe(true);
    expect(matchesBranch("v1.0", "v1x0")).toBe(false);
  });
});

describe("line hashes", () => {
  test("single lines and ranges", () => {
    expect(parseLineHash("#L5")).toEqual({ from: 5, to: 5 });
    expect(parseLineHash("#L9-L5")).toEqual({ from: 5, to: 9 });
    expect(parseLineHash("L3-4")).toEqual({ from: 3, to: 4 });
  });

  test("junk is null", () => {
    expect(parseLineHash("")).toBeNull();
    expect(parseLineHash("#readme")).toBeNull();
    expect(parseLineHash("#L0")).toBeNull();
    expect(parseLineHash("#L1x")).toBeNull();
  });

  test("round trip", () => {
    expect(lineHash({ from: 2, to: 2 })).toBe("#L2");
    expect(lineHash({ from: 2, to: 7 })).toBe("#L2-L7");
  });
});
