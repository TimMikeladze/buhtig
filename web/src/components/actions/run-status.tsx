import { StateIcon } from "@/components/state-icon";
import type { StateKind } from "@/components/state-icon";
import { cn } from "@/lib/utils";
import type { WorkflowJob, WorkflowRun } from "./use-actions";

type Status = WorkflowRun["status"];
type Conclusion = WorkflowRun["conclusion"];

/** What a run or job is doing, in one word. Queued is deliberately quiet. */
export function statusLabel(status: Status, conclusion: Conclusion): string {
  if (status !== "completed") return status === "in_progress" ? "running" : "queued";
  return conclusion ?? "completed";
}

export function runKind(status: Status, conclusion: Conclusion): StateKind {
  if (status !== "completed") return status === "in_progress" ? "run-running" : "run-queued";
  if (conclusion === "success") return "run-success";
  if (conclusion === "skipped" || conclusion === "cancelled") return "run-skipped";
  return "run-failure";
}

/** Status icon, optionally with its word. */
export function RunStatus({ run, className, iconOnly = false, size }: { run: Pick<WorkflowRun | WorkflowJob, "status" | "conclusion">; className?: string; iconOnly?: boolean; size?: number }) {
  const label = statusLabel(run.status, run.conclusion);
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[var(--mu)]", className)} title={label}>
      <StateIcon kind={runKind(run.status, run.conclusion)} title={label} size={size} />
      {!iconOnly && label}
    </span>
  );
}
