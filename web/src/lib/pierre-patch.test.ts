import { describe, expect, test } from "bun:test";
import { diffNote, filePatch, gitStatusFor, patchable, toPatch } from "./pierre-patch.ts";
import type { DiffFile } from "./types.ts";

const HUNK = `@@ -1,2 +1,3 @@\n a\n+b\n c`;

const file = (over: Partial<DiffFile>): DiffFile => ({ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0, changes: 1, patch: HUNK, ...over });

describe("filePatch", () => {
  test("a modified file gets a git header around the hunks", () => {
    expect(filePatch(file({}))).toBe(`diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n${HUNK}\n`);
  });

  test("added and removed files point one side at /dev/null", () => {
    expect(filePatch(file({ status: "added" }))).toContain("--- /dev/null");
    expect(filePatch(file({ status: "added" }))).toContain("new file mode 100644");
    expect(filePatch(file({ status: "removed" }))).toContain("+++ /dev/null");
  });

  test("a rename names both paths", () => {
    const patch = filePatch(file({ status: "renamed", previous_filename: "src/old.ts" }));
    expect(patch).toContain("rename from src/old.ts");
    expect(patch).toContain("rename to src/a.ts");
    expect(patch).toContain("--- a/src/old.ts");
  });

  test("paths with spaces are quoted", () => {
    expect(filePatch(file({ filename: "a b.ts" }))).toContain('diff --git a/"a b.ts" b/"a b.ts"');
  });
});

describe("toPatch", () => {
  test("only files with hunks appear, in order", () => {
    const files = [file({ filename: "a.ts" }), file({ filename: "b.bin", patch: undefined, binary: true }), file({ filename: "c.ts" })];
    expect(patchable(files).map((p) => p.index)).toEqual([0, 2]);
    const patch = toPatch(files);
    expect(patch.indexOf("a/a.ts")).toBeLessThan(patch.indexOf("a/c.ts"));
    expect(patch).not.toContain("b.bin");
  });
});

describe("gitStatusFor and diffNote", () => {
  test("statuses map to the tree's vocabulary", () => {
    expect(gitStatusFor(file({ status: "added" }))).toBe("added");
    expect(gitStatusFor(file({ status: "removed" }))).toBe("deleted");
    expect(gitStatusFor(file({ status: "copied" }))).toBe("renamed");
    expect(gitStatusFor(file({ status: "modified" }))).toBe("modified");
  });

  test("a file with hunks has no note; others say why", () => {
    expect(diffNote(file({}))).toBeNull();
    expect(diffNote(file({ patch: undefined, binary: true }))).toBe("Binary file not shown");
    expect(diffNote(file({ patch: undefined, status: "renamed", changes: 0 }))).toBe("File renamed without changes");
    expect(diffNote(file({ patch: undefined }))).toBe("Diff not shown (empty or too large)");
  });
});
