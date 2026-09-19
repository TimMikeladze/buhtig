// Parses the unified-diff hunks the API returns in `DiffFile.patch` (starting at the first `@@`).

export type DiffLineType = "add" | "del" | "ctx" | "meta";

export interface DiffLine {
  type: DiffLineType;
  oldNo: number | null;
  newNo: number | null;
  /** The line without its `+`/`-`/space marker; the "\ No newline" note verbatim. */
  text: string;
}

export interface Hunk {
  header: string;
  oldStart: number;
  newStart: number;
  /** Text after the second `@@` (the enclosing function or class). */
  section: string;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split("\n")) {
    const m = HUNK.exec(raw);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      cur = { header: raw, oldStart: oldNo, newStart: newNo, section: m[3] ?? "", lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur) continue;
    const marker = raw[0];
    const text = raw.slice(1);
    if (marker === "+") cur.lines.push({ type: "add", oldNo: null, newNo: newNo++, text });
    else if (marker === "-") cur.lines.push({ type: "del", oldNo: oldNo++, newNo: null, text });
    else if (marker === "\\") cur.lines.push({ type: "meta", oldNo: null, newNo: null, text: raw });
    else if (marker === " ") cur.lines.push({ type: "ctx", oldNo: oldNo++, newNo: newNo++, text });
    else if (raw === "") continue; // trailing newline or a stripped blank context line at the end
  }
  return hunks;
}

export type BarSquare = "add" | "del" | "none";

/** The five-square change bar next to a file: filled squares scale with the change, split between adds and deletes. */
export function changeBar(additions: number, deletions: number, squares = 5): BarSquare[] {
  const changes = additions + deletions;
  if (changes === 0) return Array<BarSquare>(squares).fill("none");
  const filled = Math.min(squares, Math.max(1, Math.ceil(changes / 3)));
  let add = Math.round((filled * additions) / changes);
  let del = filled - add;
  if (additions > 0 && add === 0) {
    add = 1;
    del = filled - 1;
  }
  if (deletions > 0 && del === 0 && filled > 1) {
    del = 1;
    add = filled - 1;
  }
  return [...Array<BarSquare>(add).fill("add"), ...Array<BarSquare>(del).fill("del"), ...Array<BarSquare>(squares - add - del).fill("none")];
}
