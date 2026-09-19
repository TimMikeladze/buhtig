import { Dot } from "@/components/repo/bits";
import type { PullState } from "@/lib/pulls";
import { cn } from "@/lib/utils";

const TONE = { open: "ok", merged: "merged", closed: "error" } as const;
const TEXT = { open: "Open", merged: "Merged", closed: "Closed" } as const;

/** Dot colour is state: green open, purple merged, red closed. */
export function PullDot({ state, className }: { state: PullState; className?: string }) {
  return <Dot tone={TONE[state]} className={className} />;
}

/** State pill: a bordered chip with the state dot, never a filled badge. */
export function PullBadge({ state, className }: { state: PullState; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-[9px] border border-[var(--bd)] px-2 text-[11px] font-semibold leading-[16px] text-[var(--tx)]", className)}>
      <PullDot state={state} />
      {TEXT[state]}
    </span>
  );
}
