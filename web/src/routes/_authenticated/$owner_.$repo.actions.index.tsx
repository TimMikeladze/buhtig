import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { RunStatus } from "@/components/actions/run-status";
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

  return (
    <>
      <RepoBar>
        <AppLink href={base} className={workflow ? "text-[var(--lk)]" : "font-semibold text-[var(--tx)]"}>
          All workflows
        </AppLink>
        {(workflows.data?.workflows ?? []).map((w) => (
          <AppLink
            key={w.path}
            href={`${base}?workflow=${encodeURIComponent(w.path)}`}
            className={workflow === w.path ? "font-semibold text-[var(--tx)]" : "text-[var(--lk)]"}
          >
            {w.name}
          </AppLink>
        ))}
        <span className="ml-auto flex items-center gap-2">
          {runs.data && <span className="text-[var(--mu)]">{runs.data.total_count} runs</span>}
          {(repoInfo?.permission === "write" || repoInfo?.permission === "admin") && (
            <DispatchForm owner={owner} repo={repo} workflows={workflows.data?.workflows ?? []} defaultBranch={repoInfo.default_branch} />
          )}
        </span>
      </RepoBar>

      <RepoBody>
        {(workflows.data?.workflows ?? [])
          .filter((w) => w.state === "invalid")
          .map((w) => (
            <Box key={w.path} className="border-[var(--er)]">
              <BoxHeader>
                <b className="font-semibold text-[var(--er)]">{w.path} is not a valid workflow</b>
              </BoxHeader>
              {w.errors.map((error, i) => (
                <p key={i} className="px-2.5 py-1 text-[var(--mu)]">
                  {error.line ? `line ${error.line}, col ${error.col}: ` : ""}
                  {error.message}
                </p>
              ))}
            </Box>
          ))}

        {runs.error ? (
          <p className="py-3 text-[var(--er)]">{runs.error.message}</p>
        ) : !runs.data ? (
          <p className="py-3 text-[var(--mu)]">Loading…</p>
        ) : list.length === 0 ? (
          <p className="py-3 text-[var(--mu)]">No workflow runs yet. Push a `.github/workflows/*.yml` and they appear here.</p>
        ) : (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">Workflow runs</b>
            </BoxHeader>
            {list.map((run) => (
              <div
                key={run.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 border-b border-[var(--bd)] px-2.5 py-1 last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_auto_90px]"
              >
                <span className="flex min-w-0 items-center gap-[5px]">
                  <RunStatus run={run} className="shrink-0" />
                  <AppLink href={`${base}/${run.id}`} className="min-w-0 truncate font-semibold text-[var(--lk)]">
                    {run.name} #{run.run_number}
                    {run.run_attempt > 1 ? ` (attempt ${run.run_attempt})` : ""}
                  </AppLink>
                </span>
                <span className="hidden min-w-0 items-center gap-2 truncate text-[var(--mu)] md:flex">
                  <Pill>{run.event}</Pill>
                  {run.head_branch && <span className="truncate">{run.head_branch}</span>}
                  <Sha owner={owner} repo={repo} sha={run.head_sha} />
                </span>
                <span className="hidden truncate text-[var(--mu)] md:block">{run.actor?.username ?? ""}</span>
                <span className="text-right text-[var(--mu)]">
                  <RelativeTime date={run.created_at} />
                </span>
              </div>
            ))}
          </Box>
        )}
      </RepoBody>
    </>
  );
}
