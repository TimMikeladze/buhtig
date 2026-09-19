import { Dot } from "@/components/repo/bits";
import { cn } from "@/lib/utils";

/** Closed issues use the merged/purple dot ("done"); green is reserved for open. */
export const stateTone = (state: "open" | "closed") => (state === "open" ? "ok" : "merged");

export function StateDot({ state, className }: { state: "open" | "closed"; className?: string }) {
  return <Dot tone={stateTone(state)} className={className} />;
}

/** Filled state pill for the detail header: Open / Closed. */
export function StateBadge({ state, className }: { state: "open" | "closed"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[9px] px-2 text-[11px] font-bold leading-[18px] text-[var(--bg)]",
        state === "open" ? "bg-[var(--ok)]" : "bg-[#8a5cf6]",
        className,
      )}
    >
      <span className="size-[6px] rounded-full bg-[var(--bg)] opacity-80" />
      {state === "open" ? "Open" : "Closed"}
    </span>
  );
}
