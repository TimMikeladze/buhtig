// File-name → language, for the labels we show beside a file. Syntax highlighting itself is Shiki's job,
// inside `@pierre/diffs` (see `lib/pierre.ts`).
import { extensionOf } from "./repo-paths.ts";

const BY_EXTENSION: Record<string, string> = {
  sh: "bash", bash: "bash", zsh: "bash", c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp", cs: "csharp", css: "css",
  diff: "diff", patch: "diff", go: "go", ini: "ini", toml: "ini", cfg: "ini", java: "java",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", json: "json", jsonc: "json", kt: "kotlin",
  md: "markdown", markdown: "markdown", php: "php", py: "python", rb: "ruby", rs: "rust", scss: "scss", sql: "sql",
  swift: "swift", ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", yml: "yaml", yaml: "yaml",
};

const BY_NAME: Record<string, string> = { dockerfile: "dockerfile", ".gitignore": "bash", ".env": "bash", makefile: "bash" };

const LABELS: Record<string, string> = {
  bash: "Shell", c: "C", cpp: "C++", csharp: "C#", css: "CSS", diff: "Diff", dockerfile: "Dockerfile", go: "Go", ini: "INI", java: "Java",
  javascript: "JavaScript", json: "JSON", kotlin: "Kotlin", markdown: "Markdown", php: "PHP", python: "Python", ruby: "Ruby",
  rust: "Rust", scss: "SCSS", sql: "SQL", swift: "Swift", typescript: "TypeScript", xml: "HTML/XML", yaml: "YAML",
};

/** The language name for a file, or null when we have no label for it. */
export function languageFor(filename: string): string | null {
  const base = filename.slice(filename.lastIndexOf("/") + 1);
  return BY_NAME[base.toLowerCase()] ?? BY_EXTENSION[extensionOf(base)] ?? null;
}

export const languageLabel = (lang: string | null): string => (lang ? (LABELS[lang] ?? lang) : "Text");
