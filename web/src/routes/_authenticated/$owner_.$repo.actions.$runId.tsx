import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AppLink } from "@/components/app-link";
import { RunStatus } from "@/components/actions/run-status";
import { useJobLog, useRun, useRunActions, useRunJobs, type WorkflowJob } from "@/components/actions/use-actions";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader, Pill, Sha } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { Button } from "@/components/ui/button";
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

  return (
    <>
      <RepoBar>
        <AppLink href={`/${owner}/${repo}/actions`} className="text-[var(--lk)]">
          Workflow runs
        </AppLink>
        <span className="text-[var(--mu)]">/</span>
        <span className="font-semibold text-[var(--tx)]">
          {run.data ? `${run.data.name} #${run.data.run_number}` : `Run ${runId}`}
        </span>
        {run.data && <RunStatus run={run.data} />}
        {canWrite && (
          <span className="ml-auto flex gap-2">
            {run.data?.status !== "completed" && (
              <Button size="sm" variant="outline" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                Cancel run
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => rerun.mutate()} disabled={rerun.isPending}>
              Re-run
            </Button>
          </span>
        )}
      </RepoBar>

      <RepoBody>
        {run.error ? (
          <p className="py-3 text-[var(--er)]">{run.error.message}</p>
        ) : !run.data ? (
          <p className="py-3 text-[var(--mu)]">Loading…</p>
        ) : (
          <>
            <Box>
              <BoxHeader>
                <Pill>{run.data.event}</Pill>
                {run.data.head_branch && <span className="truncate">{run.data.head_branch}</span>}
                <Sha owner={owner} repo={repo} sha={run.data.head_sha} />
                <span className="truncate">{run.data.workflow_path}</span>
                {run.data.actor && <span className="truncate">by {run.data.actor.username}</span>}
                <span className="ml-auto">
                  <RelativeTime date={run.data.created_at} />
                </span>
              </BoxHeader>
            </Box>

            <div className="grid gap-3 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
              <Box className="mb-0">
                <BoxHeader>
                  <b className="font-semibold text-[var(--tx)]">Jobs</b>
                  <span className="ml-auto">{list.length}</span>
                </BoxHeader>
                {list.map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => setSelected(job.id)}
                    className={cn(
                      "flex w-full items-center gap-[5px] border-b border-[var(--bd)] px-2.5 py-1 text-left last:border-b-0 hover:bg-[var(--hd)]",
                      job.id === selected && "bg-[var(--hd)]",
                    )}
                  >
                    <RunStatus run={job} className="shrink-0" />
                    <span className="min-w-0 truncate text-[var(--tx)]">{job.name}</span>
                  </button>
                ))}
                {list.length === 0 && <p className="px-2.5 py-1 text-[var(--mu)]">No jobs.</p>}
              </Box>

              {active ? (
                <JobPanel owner={owner} repo={repo} job={active} />
              ) : (
                <Box className="mb-0">
                  <p className="px-2.5 py-1 text-[var(--mu)]">Select a job to see its log.</p>
                </Box>
              )}
            </div>
          </>
        )}
      </RepoBody>
    </>
  );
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
    <Box className="mb-0">
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">{job.name}</b>
        <RunStatus run={job} />
        {job.runner_name && <Pill>{job.runner_name}</Pill>}
        {job.labels.length > 0 && <span className="truncate">{job.labels.join(", ")}</span>}
        <label className="ml-auto flex items-center gap-1">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          follow
        </label>
      </BoxHeader>

      {job.steps.length > 0 && (
        <div className="border-b border-[var(--bd)]">
          {job.steps.map((step, i) => (
            <div key={`${step.id}-${i}`} className="flex items-center gap-2 px-2.5 py-[3px] text-[var(--mu)]">
              <span className="w-[62px] shrink-0">{step.conclusion ?? step.outcome ?? ""}</span>
              <span className="min-w-0 truncate">{step.name}</span>
            </div>
          ))}
        </div>
      )}
      {job.error && <p className="border-b border-[var(--bd)] px-2.5 py-1 text-[var(--er)]">{job.error}</p>}

      <div className="max-h-[60vh] overflow-auto bg-[var(--bg)] px-2.5 py-1 font-mono text-[11px] leading-[17px]">
        {lines.length === 0 ? (
          <p className="text-[var(--mu)]">{live ? "Waiting for output…" : "No output."}</p>
        ) : (
          lines.map((line) => (
            <div key={line.seq} className={cn("whitespace-pre-wrap", line.stream === "stderr" && "text-[var(--er)]")}>
              {line.line}
            </div>
          ))
        )}
        <div ref={end} />
      </div>
    </Box>
  );
}
