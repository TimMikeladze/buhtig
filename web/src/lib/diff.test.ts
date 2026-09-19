import { describe, expect, test } from "bun:test";
import { changeBar, parsePatch } from "./diff.ts";

const PATCH = `@@ -3,7 +3,9 @@ import type { Server } from "bun";
 
 const app = new Hono();
+const started = Date.now();
+
 app.get("/", (c) => c.text("ok"));
-app.get("/x", (c) => c.text("x"));
 export default app;
@@ -20,2 +22,3 @@ function tail() {
 a
+b
\\ No newline at end of file
`;

describe("parsePatch", () => {
  const hunks = parsePatch(PATCH);

  test("finds each hunk with its start lines and section", () => {
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ oldStart: 3, newStart: 3, section: 'import type { Server } from "bun";' });
    expect(hunks[1]).toMatchObject({ oldStart: 20, newStart: 22, section: "function tail() {" });
  });

  test("numbers old and new sides independently", () => {
    const lines = hunks[0]!.lines;
    expect(lines.map((l) => l.type)).toEqual(["ctx", "ctx", "add", "add", "ctx", "del", "ctx"]);
    expect(lines[0]).toMatchObject({ oldNo: 3, newNo: 3, text: "" });
    expect(lines[2]).toMatchObject({ oldNo: null, newNo: 5, text: "const started = Date.now();" });
    expect(lines[5]).toMatchObject({ oldNo: 6, newNo: null, text: 'app.get("/x", (c) => c.text("x"));' });
    expect(lines[6]).toMatchObject({ oldNo: 7, newNo: 8 });
  });

  test("keeps the no-newline note as a meta line without numbers", () => {
    const last = hunks[1]!.lines.at(-1)!;
    expect(last).toEqual({ type: "meta", oldNo: null, newNo: null, text: "\\ No newline at end of file" });
  });

  test("a hunk header without counts, and empty input", () => {
    expect(parsePatch("@@ -1 +1 @@\n-a\n+b")[0]!.lines.map((l) => [l.type, l.oldNo, l.newNo])).toEqual([["del", 1, null], ["add", null, 1]]);
    expect(parsePatch("")).toEqual([]);
  });
});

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
