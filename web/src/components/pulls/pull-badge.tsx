import { StateIcon, StatePill } from "@/components/state-icon";
import type { StateKind } from "@/components/state-icon";
import type { PullState } from "@/lib/pulls";

export const pullKind = (state: PullState, draft = false): StateKind => (state === "open" && draft ? "pr-draft" : `pr-${state}`);

/** PR state as its icon: green open, purple merged, red closed, grey draft. */
export function PullDot({ state, draft, className, size }: { state: PullState; draft?: boolean; className?: string; size?: number }) {
  return <StateIcon kind={pullKind(state, draft)} className={className} size={size} />;
}

/** Filled state pill for the PR header. */
export function PullBadge({ state, draft, className }: { state: PullState; draft?: boolean; className?: string }) {
  return <StatePill kind={pullKind(state, draft)} className={className} />;
}
