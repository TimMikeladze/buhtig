import { createFileRoute } from "@tanstack/react-router";
import { CalendarClock, CircleAlert, GitBranch, PlayCircle, Timer, Workflow } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { EmptyState } from "@/components/empty-state";
import { RunStatus, statusLabel } from "@/components/actions/run-status";
import { cn } from "@/lib/utils";
import { DispatchForm } from "@/components/actions/dispatch-form";
import { useRuns, useWorkflows } from "@/components/actions/use-actions";
import { useRepo } from "@/components/repo/use-repo";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader, Pill, Sha } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/actions/")({
  component: RunsPage,
  validateSearch: (search: Record<string, unknown>) => ({ workflow: typeof search.workflow === "string" ? search.workflow : undefined }),
});

function RunsPage() {
  const { owner, repo } = Route.useParams();
  const { workflow } = Route.useSearch();
  const { data: repoInfo } = useRepo(owner, repo);
  const workflows = useWorkflows(owner, repo);
  const runs = useRuns(owner, repo, { workflow });
  const list = runs.data?.workflow_runs ?? [];
  const base = `/${owner}/${repo}/actions`;

  const workflowList = workflows.data?.workflows ?? [];
  const current = workflowList.find((w) => w.path === workflow);
  const canRun = repoInfo?.permission === "write" || repoInfo?.permission === "admin";

  return (
    <>
      <RepoBar>
        <h2 className="hidden text-base font-semibold text-[var(--tx)] md:block">{current ? current.name : "All workflows"}</h2>
        {current && <span className="mono hidden truncate text-xs text-[var(--mu)] md:inline">{current.path}</span>}
        <span className="ml-auto flex items-center gap-2">
          {canRun && <DispatchForm owner={owner} repo={repo} workflows={workflowList} defaultBranch={repoInfo.default_branch} />}
        </span>
      </RepoBar>

      <RepoBody>
        <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)] md:gap-6">
          <nav aria-label="Workflows" className="-mx-1 flex gap-1 overflow-x-auto px-1 md:flex-col md:overflow-visible">
            <WorkflowLink href={base} on={!workflow} icon={Workflow}>
              All workflows
            </WorkflowLink>
            {workflowList.map((w) => (
              <WorkflowLink key={w.path} href={`${base}?workflow=${encodeURIComponent(w.path)}`} on={workflow === w.path} icon={w.state === "invalid" ? CircleAlert : PlayCircle} danger={w.state === "invalid"}>
                {w.name}
              </WorkflowLink>
            ))}
          </nav>

          <div className="min-w-0">
            {workflowList
              .filter((w) => w.state === "invalid")
              .map((w) => (
                <Box key={w.path} className="border-[color-mix(in_srgb,var(--er)_45%,transparent)]">
                  <BoxHeader className="bg-[color-mix(in_srgb,var(--er)_8%,var(--pn))]">
                    <CircleAlert size={15} className="text-[var(--er)]" />
                    <b className="font-semibold text-[var(--tx)]">
                      <span className="mono">{w.path}</span> is not a valid workflow
                    </b>
                  </BoxHeader>
                  {w.errors.map((error, i) => (
                    <p key={i} className="mono border-b border-[var(--bd)] px-4 py-2 text-xs text-[var(--mu)] last:border-b-0">
                      {error.line ? `line ${error.line}, col ${error.col}: ` : ""}
                      {error.message}
                    </p>
                  ))}
                </Box>
              ))}

            <Box>
              <BoxHeader>
                <b className="font-semibold text-[var(--tx)]">{runs.data ? `${runs.data.total_count} workflow ${runs.data.total_count === 1 ? "run" : "runs"}` : "Workflow runs"}</b>
              </BoxHeader>
              {runs.error ? (
                <p className="px-4 py-3 text-[var(--er)]">{runs.error.message}</p>
              ) : !runs.data ? (
                <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
              ) : list.length === 0 ? (
                <EmptyState
                  icon={PlayCircle}
                  title="No workflow runs yet"
                  description={
                    <>
                      Push a workflow file to <code>.github/workflows/</code> and its runs appear here.
                    </>
                  }
                />
              ) : (
                list.map((run) => (
                  <div key={run.id} className="group relative flex items-start gap-3 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
                    <RunStatus run={run} iconOnly className="mt-[2px] shrink-0" />
                    <div className="min-w-0 flex-1">
                      <AppLink href={`${base}/${run.id}`} className="block truncate text-[14px] font-semibold leading-5 text-[var(--tx)] after:absolute after:inset-0 hover:text-[var(--lk)]">
                        {run.name} <span className="font-normal text-[var(--mu)]">#{run.run_number}</span>
                        {run.run_attempt > 1 && <span className="font-normal text-[var(--mu)]"> · attempt {run.run_attempt}</span>}
                      </AppLink>
                      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--mu)]">
                        <span className="capitalize">{statusLabel(run.status, run.conclusion)}</span>
                        <span>·</span>
                        <Pill>{run.event}</Pill>
                        {run.head_branch && (
                          <span className="mono inline-flex max-w-[200px] items-center gap-1 truncate rounded bg-[var(--hd)] px-1 text-[11px] group-hover:bg-[var(--hv)]">
                            <GitBranch size={11} className="shrink-0" />
                            {run.head_branch}
                          </span>
                        )}
                        <Sha owner={owner} repo={repo} sha={run.head_sha} className="relative text-[11px]" />
                        {run.actor && (
                          <span className="inline-flex items-center gap-1">
                            <Avatar username={run.actor.username} size={16} />
                            {run.actor.username}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-0.5 pt-0.5 text-xs text-[var(--mu)]">
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock size={12} />
                        <RelativeTime date={run.created_at} />
                      </span>
                      {run.started_at && (
                        <span className="mono inline-flex items-center gap-1 text-[11px]">
                          <Timer size={12} />
                          {duration(run.started_at, run.completed_at)}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </Box>
          </div>
        </div>
      </RepoBody>
    </>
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

function WorkflowLink({ href, on, icon: Icon, danger, children }: { href: string; on: boolean; icon: LucideIcon; danger?: boolean; children: ReactNode }) {
  return (
    <AppLink
      href={href}
      aria-current={on ? "page" : undefined}
      className={cn(
        "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-[13px] whitespace-nowrap text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]",
        on && "bg-[var(--hv)] font-semibold text-[var(--tx)]",
      )}
    >
      <Icon size={15} className={cn("shrink-0", danger && "text-[var(--er)]")} />
      <span className="truncate">{children}</span>
    </AppLink>
  );
}
