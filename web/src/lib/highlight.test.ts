import { describe, expect, test } from "bun:test";
import { highlightLines, languageFor, languageLabel, splitHtmlLines } from "./highlight.ts";

describe("languageFor", () => {
  test("by extension and by name", () => {
    expect(languageFor("src/server.ts")).toBe("typescript");
    expect(languageFor("a/b/App.TSX")).toBe("typescript");
    expect(languageFor("Dockerfile")).toBe("dockerfile");
    expect(languageFor("README.md")).toBe("markdown");
    expect(languageFor("LICENSE")).toBeNull();
    expect(languageFor("archive.tar.gz")).toBeNull();
  });

  test("labels", () => {
    expect(languageLabel("typescript")).toBe("TypeScript");
    expect(languageLabel(null)).toBe("Text");
  });
});

describe("splitHtmlLines", () => {
  test("plain text", () => {
    expect(splitHtmlLines("a\nb")).toEqual(["a", "b"]);
  });

  test("a span crossing lines is closed and reopened", () => {
    const html = 'x <span class="hljs-comment">/* a\nb */</span> y\nz';
    expect(splitHtmlLines(html)).toEqual([
      'x <span class="hljs-comment">/* a</span>',
      '<span class="hljs-comment">b */</span> y',
      "z",
    ]);
  });

  test("nested spans reopen in order", () => {
    const html = '<span class="a"><span class="b">1\n2</span></span>';
    expect(splitHtmlLines(html)).toEqual(['<span class="a"><span class="b">1</span></span>', '<span class="a"><span class="b">2</span></span>']);
  });

  test("a trailing newline yields a final empty line", () => {
    expect(splitHtmlLines("a\n")).toEqual(["a", ""]);
  });
});

describe("highlightLines", () => {
  test("escapes markup and keeps the line count", async () => {
    const lines = await highlightLines("typescript", 'const a = "<b>";\n// note\n');
    expect(lines).not.toBeNull();
    expect(lines).toHaveLength(3);
    expect(lines![0]).toContain("hljs-keyword");
    expect(lines![0]).not.toContain("<b>");
    expect(lines![0]).toContain("&lt;b&gt;");
    expect(lines![1]).toContain("hljs-comment");
  });

  test("an unknown language is null", async () => {
    expect(await highlightLines("klingon", "x")).toBeNull();
  });
});
