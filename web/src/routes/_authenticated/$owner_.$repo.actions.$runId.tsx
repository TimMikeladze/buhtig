import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, CircleAlert, GitBranch, RotateCw, Square, TerminalSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { RunStatus } from "@/components/actions/run-status";
import { useJobLog, useRun, useRunActions, useRunJobs, type WorkflowJob, type WorkflowJobStep } from "@/components/actions/use-actions";
import { btn, btnDanger } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { StateIcon } from "@/components/state-icon";
import type { StateKind } from "@/components/state-icon";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader, Pill, Sha } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
import { useRepo } from "@/components/repo/use-repo";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/actions/$runId")({
  component: RunPage,
});

function RunPage() {
  const { owner, repo, runId } = Route.useParams();
  const id = Number(runId);
  const { data: repoInfo } = useRepo(owner, repo);
  const run = useRun(owner, repo, id);
  const jobs = useRunJobs(owner, repo, id);
  const { rerun, cancel } = useRunActions(owner, repo, id);
  const [selected, setSelected] = useState<number | null>(null);

  const list = jobs.data?.jobs ?? [];
  // Follow the first job that is actually doing something; otherwise the first one.
  useEffect(() => {
    if (selected !== null || list.length === 0) return;
    setSelected((list.find((job) => job.status === "in_progress") ?? list[0])!.id);
  }, [list, selected]);

  const canWrite = repoInfo?.permission === "write" || repoInfo?.permission === "admin";
  const active = list.find((job) => job.id === selected) ?? null;

  const actions = canWrite && (
    <span className="flex gap-2">
      {run.data && run.data.status !== "completed" && (
        <button type="button" className={btnDanger} onClick={() => cancel.mutate()} disabled={cancel.isPending}>
          <Square /> <span className="hidden sm:inline">Cancel run</span>
        </button>
      )}
      <button type="button" className={btn} onClick={() => rerun.mutate()} disabled={rerun.isPending}>
        <RotateCw /> <span className="hidden sm:inline">Re-run</span>
      </button>
    </span>
  );

  const compact = (
    <CompactBar actions={actions}>
      {run.data && <RunStatus run={run.data} iconOnly />}
      <CompactTitle>
        {run.data ? run.data.name : `Run ${runId}`} {run.data && <span className="font-normal text-[var(--mu)]">#{run.data.run_number}</span>}
      </CompactTitle>
      {active && <span className="hidden min-w-0 truncate text-[13px] text-[var(--mu)] md:inline">· {active.name}</span>}
    </CompactBar>
  );

  return (
    <>
      <CollapsibleHeader compact={compact}>
      <RepoBar className="gap-3">
        <div className="min-w-0 flex-1">
          <AppLink href={`/${owner}/${repo}/actions`} className="inline-flex items-center gap-1 text-xs text-[var(--mu)] hover:text-[var(--lk)]">
            <ArrowLeft size={12} /> Workflow runs
          </AppLink>
          <div className="mt-1 flex min-w-0 items-center gap-2">
            {run.data && <RunStatus run={run.data} iconOnly size={20} />}
            <h1 className="min-w-0 truncate text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">
              {run.data ? run.data.name : `Run ${runId}`} {run.data && <span className="font-normal text-[var(--mu)]">#{run.data.run_number}</span>}
            </h1>
          </div>
        </div>
        {canWrite && (
          <span className="flex gap-2">
            {run.data && run.data.status !== "completed" && (
              <button type="button" className={btnDanger} onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                <Square /> Cancel run
              </button>
            )}
            <button type="button" className={btn} onClick={() => rerun.mutate()} disabled={rerun.isPending}>
              <RotateCw /> Re-run
            </button>
          </span>
        )}
      </RepoBar>
      </CollapsibleHeader>

      <RepoBody>
        {run.error ? (
          <p className="py-3 text-[var(--er)]">{run.error.message}</p>
        ) : !run.data ? (
          <p className="py-3 text-[var(--mu)]">Loading…</p>
        ) : (
          <>
            <Box>
              <div className="grid grid-cols-2 gap-px bg-[var(--bd)] sm:grid-cols-4">
                <Fact label="Status">
                  <RunStatus run={run.data} className="capitalize text-[var(--tx)]" />
                </Fact>
                <Fact label="Triggered">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Pill>{run.data.event}</Pill>
                    {run.data.actor && (
                      <span className="inline-flex min-w-0 items-center gap-1">
                        <Avatar username={run.data.actor.username} size={16} />
                        <span className="truncate">{run.data.actor.username}</span>
                      </span>
                    )}
                  </span>
                </Fact>
                <Fact label="Commit">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {run.data.head_branch && (
                      <span className="mono inline-flex min-w-0 items-center gap-1 truncate text-xs">
                        <GitBranch size={12} className="shrink-0 text-[var(--mu)]" />
                        <span className="truncate">{run.data.head_branch}</span>
                      </span>
                    )}
                    <Sha owner={owner} repo={repo} sha={run.data.head_sha} />
                  </span>
                </Fact>
                <Fact label="Started">
                  <RelativeTime date={run.data.created_at} />
                  <span className="mono ml-1 truncate text-xs text-[var(--mu)]">{run.data.workflow_path.split("/").pop()}</span>
                </Fact>
              </div>
            </Box>

            <div className="grid gap-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
              <Box className="mb-0 self-start">
                <BoxHeader>
                  <b className="font-semibold text-[var(--tx)]">Jobs</b>
                  <span className="ml-auto mono text-xs">{list.length}</span>
                </BoxHeader>
                <div className="p-1">
                  {list.map((job) => (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => setSelected(job.id)}
                      aria-current={job.id === selected ? "true" : undefined}
                      className={cn(
                        "flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] text-[var(--tx)] transition-colors hover:bg-[var(--hv)]",
                        job.id === selected && "bg-[var(--acb)] font-medium hover:bg-[var(--acb)]",
                      )}
                    >
                      <RunStatus run={job} iconOnly className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{job.name}</span>
                      {job.started_at && <span className="mono shrink-0 text-[11px] text-[var(--mu)]">{duration(job.started_at, job.completed_at)}</span>}
                    </button>
                  ))}
                  {list.length === 0 && <p className="px-2.5 py-2 text-[var(--mu)]">No jobs.</p>}
                </div>
              </Box>

              {active ? (
                <JobPanel owner={owner} repo={repo} job={active} />
              ) : (
                <Box className="mb-0">
                  <EmptyState icon={TerminalSquare} title="Select a job" description="Its steps and log show up here." />
                </Box>
              )}
            </div>
          </>
        )}
      </RepoBody>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 bg-[var(--pn)] px-4 py-3">
      <div className="text-xs text-[var(--mu)]">{label}</div>
      <div className="mt-1 flex min-w-0 items-center text-[13px] text-[var(--tx)]">{children}</div>
    </div>
  );
}

/** `1m 04s`, `12s`; a running job counts up to now. */
function duration(start: string, end: string | null): string {
  const ms = Math.max(0, (end ? Date.parse(end) : Date.now()) - Date.parse(start));
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function stepKind(step: WorkflowJobStep): StateKind {
  const c = step.conclusion ?? step.outcome;
  if (c === "success") return "run-success";
  if (c === "failure") return "run-failure";
  if (c === "skipped" || c === "cancelled") return "run-skipped";
  return "run-queued";
}

function JobPanel({ owner, repo, job }: { owner: string; repo: string; job: WorkflowJob }) {
  const live = job.status !== "completed";
  const lines = useJobLog(owner, repo, job.id, live);
  const end = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);

  useEffect(() => {
    if (follow && live) end.current?.scrollIntoView({ block: "nearest" });
  }, [lines.length, follow, live]);

  return (
    <Box className="mb-0 min-w-0">
      <BoxHeader className="flex-wrap gap-y-1 whitespace-normal">
        <RunStatus run={job} iconOnly />
        <b className="font-semibold text-[var(--tx)]">{job.name}</b>
        {job.runner_name && <Pill className="mono">{job.runner_name}</Pill>}
        {job.labels.length > 0 && <span className="mono truncate text-xs">{job.labels.join(", ")}</span>}
        <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs">
          <input type="checkbox" className="size-3.5 accent-[var(--ac)]" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          Follow log
        </label>
      </BoxHeader>

      {job.steps.length > 0 && (
        <ol className="border-b border-[var(--bd)] py-1">
          {job.steps.map((step, i) => (
            <li key={`${step.id}-${i}`} className="flex h-8 items-center gap-2.5 px-4 text-[13px]">
              <StateIcon kind={stepKind(step)} size={14} title={step.conclusion ?? step.outcome ?? "pending"} />
              <span className="min-w-0 flex-1 truncate text-[var(--tx)]">{step.name}</span>
              <span className="text-xs text-[var(--mu)]">{step.conclusion ?? step.outcome ?? ""}</span>
            </li>
          ))}
        </ol>
      )}
      {job.error && (
        <p className="flex items-start gap-2 border-b border-[var(--bd)] bg-[color-mix(in_srgb,var(--er)_7%,var(--pn))] px-4 py-2 text-[13px] text-[var(--er)]">
          <CircleAlert size={15} className="mt-0.5 shrink-0" />
          {job.error}
        </p>
      )}

      <div className="mono max-h-[60vh] overflow-auto bg-[#151411] py-2 text-[12px] leading-[20px] text-[#e6e2d6] dark:bg-[#0a0908]">
        {lines.length === 0 ? (
          <p className="px-4 text-[#8d877a]">{live ? "Waiting for output…" : "No output."}</p>
        ) : (
          lines.map((line, i) => (
            <div key={line.seq} className={cn("flex gap-3 pr-4 hover:bg-white/5", line.stream === "stderr" && "text-[#ff8a80]")}>
              <span className="w-12 shrink-0 select-none text-right text-[#6c675c]">{i + 1}</span>
              <span className="min-w-0 whitespace-pre-wrap break-words">{line.line}</span>
            </div>
          ))
        )}
        <div ref={end} />
      </div>
    </Box>
  );
}
