import { StateIcon, StatePill } from "@/components/state-icon";
import type { StateKind } from "@/components/state-icon";

export const issueKind = (state: "open" | "closed"): StateKind => (state === "open" ? "issue-open" : "issue-closed");

/** Issue state as its icon: green open, purple closed ("done"). */
export function StateDot({ state, className, size }: { state: "open" | "closed"; className?: string; size?: number }) {
  return <StateIcon kind={issueKind(state)} className={className} size={size} />;
}

/** Filled state pill for the detail header: Open / Closed. */
export function StateBadge({ state, className }: { state: "open" | "closed"; className?: string }) {
  return <StatePill kind={issueKind(state)} className={className} />;
}
