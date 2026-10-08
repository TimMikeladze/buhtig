// Which collapsing header owns the sticky toolbar. Pure, so it is tested without a DOM.

export interface ToolbarEntry {
  /** Nesting depth: the repo header is 0, a PR header inside it 1. */
  depth: number;
  /** The header has scrolled under the toolbar. */
  offscreen: boolean;
}

/** The deepest off-screen header wins; at equal depth, the one registered last. Null when every header is in view. */
export function pickActive(entries: Map<string, ToolbarEntry>): string | null {
  let best: string | null = null;
  let bestDepth = -1;
  for (const [id, e] of entries) {
    if (e.offscreen && e.depth >= bestDepth) {
      best = id;
      bestDepth = e.depth;
    }
  }
  return best;
}
