// Lazy syntax highlighting: highlight.js core and each language load by dynamic import, after first paint.
import type { HLJSApi, LanguageFn } from "highlight.js";
import { extensionOf } from "./repo-paths.ts";

type Loader = () => Promise<{ default: LanguageFn }>;

const LOADERS: Record<string, Loader> = {
  bash: () => import("highlight.js/lib/languages/bash"),
  c: () => import("highlight.js/lib/languages/c"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  csharp: () => import("highlight.js/lib/languages/csharp"),
  css: () => import("highlight.js/lib/languages/css"),
  diff: () => import("highlight.js/lib/languages/diff"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  go: () => import("highlight.js/lib/languages/go"),
  ini: () => import("highlight.js/lib/languages/ini"),
  java: () => import("highlight.js/lib/languages/java"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  json: () => import("highlight.js/lib/languages/json"),
  kotlin: () => import("highlight.js/lib/languages/kotlin"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  php: () => import("highlight.js/lib/languages/php"),
  python: () => import("highlight.js/lib/languages/python"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  rust: () => import("highlight.js/lib/languages/rust"),
  scss: () => import("highlight.js/lib/languages/scss"),
  sql: () => import("highlight.js/lib/languages/sql"),
  swift: () => import("highlight.js/lib/languages/swift"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  xml: () => import("highlight.js/lib/languages/xml"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
};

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

/** The highlight.js language for a file name, or null when there is none we ship. */
export function languageFor(filename: string): string | null {
  const base = filename.slice(filename.lastIndexOf("/") + 1);
  return BY_NAME[base.toLowerCase()] ?? BY_EXTENSION[extensionOf(base)] ?? null;
}

export const languageLabel = (lang: string | null): string => (lang ? (LABELS[lang] ?? lang) : "Text");

let core: Promise<HLJSApi> | undefined;
const loaded = new Map<string, Promise<boolean>>();

function loadCore(): Promise<HLJSApi> {
  core ??= import("highlight.js/lib/core").then((m) => m.default);
  return core;
}

async function ensureLanguage(lang: string): Promise<HLJSApi | null> {
  const loader = LOADERS[lang];
  if (!loader) return null;
  const hljs = await loadCore();
  let ready = loaded.get(lang);
  if (!ready) {
    ready = loader().then((m) => {
      hljs.registerLanguage(lang, m.default);
      return true;
    });
    loaded.set(lang, ready);
  }
  await ready;
  return hljs;
}

/** Highlighted HTML (escaped by highlight.js, safe to inject) for `code`, or null when the language is unknown or fails to load. */
export async function highlight(lang: string, code: string): Promise<string | null> {
  try {
    const hljs = await ensureLanguage(lang);
    return hljs ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : null;
  } catch {
    return null;
  }
}

/**
 * Splits highlighted HTML into one HTML string per source line, closing the spans open at each line break and
 * reopening them on the next line, so every line is well-formed on its own.
 */
export function splitHtmlLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = "";
  const parts = html.split(/(<span[^>]*>|<\/span>)/);
  for (const part of parts) {
    if (part.startsWith("<span")) {
      open.push(part);
      current += part;
    } else if (part === "</span>") {
      open.pop();
      current += part;
    } else {
      const pieces = part.split("\n");
      pieces.forEach((piece, i) => {
        if (i > 0) {
          lines.push(current + "</span>".repeat(open.length));
          current = open.join("");
        }
        current += piece;
      });
    }
  }
  lines.push(current + "</span>".repeat(open.length));
  return lines;
}

/** One highlighted HTML string per line of `code`, or null. */
export async function highlightLines(lang: string, code: string): Promise<string[] | null> {
  const html = await highlight(lang, code);
  if (html === null) return null;
  const lines = splitHtmlLines(html);
  return lines.length === code.split("\n").length ? lines : null;
}
