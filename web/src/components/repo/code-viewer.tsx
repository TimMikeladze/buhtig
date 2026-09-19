import { useEffect, useMemo, useState } from "react";
import { highlightLines, languageFor } from "@/lib/highlight";
import { lineHash, parseLineHash, type LineRange } from "@/lib/repo-paths";
import { cn } from "@/lib/utils";

/** Plain lines first; the highlighted HTML (escaped by highlight.js) swaps in once the language chunk has loaded. */
function useHighlighted(lines: string[], filename: string): string[] | null {
  const [state, setState] = useState<{ key: string; html: string[] } | null>(null);
  const lang = languageFor(filename);
  const key = `${filename}\0${lines.length}\0${lines[0] ?? ""}\0${lines[lines.length - 1] ?? ""}`;

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    // After first paint, and only for files a highlight pass won't stall the page on.
    const timer = setTimeout(() => {
      if (lines.length > 4000) return;
      void highlightLines(lang, lines.join("\n")).then((html) => {
        if (!cancelled && html) setState({ key, html });
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `key` stands for the content
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, key]);

  return state?.key === key ? state.html : null;
}

function useLineRange(): [LineRange | null, (n: number, extend: boolean) => void] {
  const [range, setRange] = useState<LineRange | null>(() => parseLineHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setRange(parseLineHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const select = (n: number, extend: boolean) => {
    const next = extend && range ? { from: Math.min(range.from, n), to: Math.max(range.to, n) } : { from: n, to: n };
    setRange(next);
    window.history.replaceState(window.history.state, "", lineHash(next));
  };
  return [range, select];
}

export function splitLines(code: string): string[] {
  const lines = code.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Numbered, highlighted source: 12px/18px, horizontal scroll (never wraps), `#L5-L9` line highlight. */
export function CodeViewer({ code, filename }: { code: string; filename: string }) {
  const lines = useMemo(() => splitLines(code), [code]);
  const html = useHighlighted(lines, filename);
  const [range, select] = useLineRange();

  useEffect(() => {
    if (range) document.getElementById(`L${range.from}`)?.scrollIntoView({ block: "center" });
    // only on first render of a file
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  return (
    <div className="overflow-x-auto py-1.5 text-[11px] leading-[18px] md:text-xs">
      <div className="w-max min-w-full">
        {lines.map((line, i) => {
          const n = i + 1;
          const on = !!range && n >= range.from && n <= range.to;
          return (
            <div key={n} className={cn("flex", on && "bg-[var(--acb)]")}>
              <a
                id={`L${n}`}
                href={`#L${n}`}
                onClick={(e) => {
                  e.preventDefault();
                  select(n, e.shiftKey);
                }}
                className={cn(
                  "w-[33px] shrink-0 select-none border-l-[3px] border-r border-l-transparent border-r-[var(--bd)] pr-2.5 text-right text-[var(--mu)] opacity-80 hover:text-[var(--tx)] md:w-[47px]",
                  on && "border-l-[var(--ac)]",
                )}
              >
                {n}
              </a>
              {html ? (
                // highlight.js output: every text node is HTML-escaped, spans carry only `hljs-*` classes
                <code className="flex-1 whitespace-pre pl-3 pr-3" dangerouslySetInnerHTML={{ __html: html[i] || " " }} />
              ) : (
                <code className="flex-1 whitespace-pre pl-3 pr-3">{line || " "}</code>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
