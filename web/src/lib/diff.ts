// Helpers for the changed-files summary. Diff parsing and rendering live in `@pierre/diffs` (see `lib/pierre.ts`).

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
