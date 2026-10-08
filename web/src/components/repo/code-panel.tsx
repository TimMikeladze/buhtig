import { File } from "@pierre/diffs/react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useCodePref, useCodeTheme } from "@/lib/pierre";
import { lineHash, parseLineHash, type LineRange } from "@/lib/repo-paths";

/** `#L5-L9` in the address bar, kept in step with the viewer's own selection. */
function useLineRange(): [LineRange | null, (range: LineRange | null) => void] {
  const [range, setRange] = useState<LineRange | null>(() => parseLineHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setRange(parseLineHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const select = (next: LineRange | null) => {
    setRange(next);
    window.history.replaceState(window.history.state, "", next ? lineHash(next) : window.location.pathname + window.location.search);
  };
  return [range, select];
}

/** App fonts and panel colours for `@pierre/diffs` (custom properties inherit into its shadow root). */
export const codeVars = {
  "--diffs-font-family": "var(--font-mono)",
  "--diffs-header-font-family": "var(--font-sans)",
  "--diffs-font-size": "12.5px",
  "--diffs-line-height": "20px",
  "--diffs-light-bg": "#ffffff",
  "--diffs-dark-bg": "#161512",
} as CSSProperties;

export function splitLines(code: string): string[] {
  const lines = code.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** One file, syntax highlighted by `@pierre/diffs`, with line numbers, selectable lines and a wrap toggle. */
export function CodePanel({ code, filename, cacheKey }: { code: string; filename: string; cacheKey?: string }) {
  const themeType = useCodeTheme();
  const [wrap] = useCodePref<boolean>("wrap", false);
  const [range, select] = useLineRange();
  const file = useMemo(() => ({ name: filename, contents: code, cacheKey }), [filename, code, cacheKey]);

  return (
    <div style={codeVars} className="py-1">
    <File
      file={file}
      selectedLines={range ? { start: range.from, end: range.to } : null}
      options={{
        themeType,
        overflow: wrap ? "wrap" : "scroll",
        disableFileHeader: true,
        enableLineSelection: true,
        controlledSelection: true,
        lineHoverHighlight: "number",
        onLineSelected: (next) => select(next ? { from: next.start, to: next.end } : null),
      }}
    />
    </div>
  );
}
