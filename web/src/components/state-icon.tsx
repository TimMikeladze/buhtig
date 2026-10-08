import { CircleCheck, CircleDashed, CircleDot, CircleSlash, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, LoaderCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Every state the UI shows: issues, pull requests and workflow runs. Each has an icon, a colour and a word, never colour alone. */
export type StateKind =
  | "issue-open"
  | "issue-closed"
  | "pr-open"
  | "pr-merged"
  | "pr-closed"
  | "pr-draft"
  | "run-success"
  | "run-failure"
  | "run-running"
  | "run-queued"
  | "run-skipped";

const STATES: Record<StateKind, { icon: LucideIcon; color: string; label: string }> = {
  "issue-open": { icon: CircleDot, color: "var(--ok)", label: "Open" },
  "issue-closed": { icon: CircleCheck, color: "var(--merged)", label: "Closed" },
  "pr-open": { icon: GitPullRequest, color: "var(--ok)", label: "Open" },
  "pr-merged": { icon: GitMerge, color: "var(--merged)", label: "Merged" },
  "pr-closed": { icon: GitPullRequestClosed, color: "var(--er)", label: "Closed" },
  "pr-draft": { icon: GitPullRequestDraft, color: "var(--mu)", label: "Draft" },
  "run-success": { icon: CircleCheck, color: "var(--ok)", label: "Success" },
  "run-failure": { icon: CircleX, color: "var(--er)", label: "Failure" },
  "run-running": { icon: LoaderCircle, color: "var(--wn)", label: "Running" },
  "run-queued": { icon: CircleDashed, color: "var(--mu)", label: "Queued" },
  "run-skipped": { icon: CircleSlash, color: "var(--mu)", label: "Skipped" },
};

export const stateLabel = (kind: StateKind) => STATES[kind].label;

/** The state's icon in its colour. */
export function StateIcon({ kind, size = 16, className, title }: { kind: StateKind; size?: number; className?: string; title?: string }) {
  const { icon: Icon, color, label } = STATES[kind];
  return (
    <Icon
      size={size}
      strokeWidth={2}
      aria-label={title ?? label}
      role="img"
      className={cn("shrink-0", kind === "run-running" && "animate-spin [animation-duration:1.6s]", className)}
      style={{ color }}
    />
  );
}

/** Filled pill for detail headers: icon + word on the state's colour. */
export function StatePill({ kind, label, className }: { kind: StateKind; label?: string; className?: string }) {
  const { icon: Icon, color, label: fallback } = STATES[kind];
  return (
    <span className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium", className)} style={{ backgroundColor: color, color: "var(--pn)" }}>
      <Icon size={15} strokeWidth={2.25} aria-hidden />
      {label ?? fallback}
    </span>
  );
}
