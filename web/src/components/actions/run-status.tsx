import { Dot } from "@/components/repo/bits";
import { cn } from "@/lib/utils";
import type { WorkflowJob, WorkflowRun } from "./use-actions";

type Status = WorkflowRun["status"];
type Conclusion = WorkflowRun["conclusion"];

/** What a run or job is doing, in one word and one colour. Queued is deliberately quiet. */
export function statusLabel(status: Status, conclusion: Conclusion): string {
  if (status !== "completed") return status === "in_progress" ? "running" : "queued";
  return conclusion ?? "completed";
}

function tone(status: Status, conclusion: Conclusion): "ok" | "warn" | "error" | "merged" {
  if (status !== "completed") return status === "in_progress" ? "warn" : "merged";
  if (conclusion === "success") return "ok";
  if (conclusion === "skipped" || conclusion === "cancelled") return "merged";
  return "error";
}

export function RunStatus({ run, className }: { run: Pick<WorkflowRun | WorkflowJob, "status" | "conclusion">; className?: string }) {
  const label = statusLabel(run.status, run.conclusion);
  return (
    <span className={cn("inline-flex items-center gap-[5px] text-[var(--mu)]", className)}>
      <Dot tone={tone(run.status, run.conclusion)} className={run.status === "in_progress" ? "animate-pulse" : undefined} />
      {label}
    </span>
  );
}
