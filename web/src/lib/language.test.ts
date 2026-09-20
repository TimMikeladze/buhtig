import { describe, expect, test } from "bun:test";
import { languageFor, languageLabel } from "./language.ts";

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
