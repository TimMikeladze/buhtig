import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Check, FileDiff, GitPullRequest, MessageSquare, Plus, Search } from "lucide-react";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btnPrimary, input, segment, segmented } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { LabelChip } from "@/components/issues/label-chip";
import { PullDot } from "@/components/pulls/pull-badge";
import { usePullList } from "@/components/pulls/use-pulls";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { canTriage, issueCountLabel } from "@/lib/issues";
import { pullState, type PullFilterState } from "@/lib/pulls";
import { cn } from "@/lib/utils";

interface PullSearch {
  state?: "closed" | "merged";
}

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pulls/")({
  validateSearch: (s: Record<string, unknown>): PullSearch => ({ state: s.state === "closed" || s.state === "merged" ? s.state : undefined }),
  component: PullsPage,
});

function PullsPage() {
  const { owner, repo: name } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const { data: repo } = useRepo(owner, name);
  const all = usePullList(owner, name, "all");
  const state: PullFilterState = search.state ?? "open";
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  const counts = { open: 0, merged: 0, closed: 0 };
  for (const p of all.data ?? []) counts[pullState(p)]++;
  const pulls = (all.data ?? []).filter((p) => pullState(p) === state);
  const go = (s: PullFilterState) => void navigate({ to: `${base}/pulls` as "/", search: (s === "open" ? {} : { state: s }) as never });
  const count = (n: number) => (all.data ? issueCountLabel(n) : "…");

  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? pulls.filter((p) => p.title.toLowerCase().includes(needle) || `#${p.number}` === needle) : pulls;

  return (
    <>
      <RepoBar>
        <div className="relative min-w-0 basis-full sm:max-w-[360px] sm:flex-1 sm:basis-auto">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--mu)]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter pull requests by title" aria-label="Filter pull requests by title" className={cn(input, "pl-8")} />
        </div>
        <span className="ml-auto" />
        {canTriage(repo?.permission) && (
          <AppLink href={`${base}/compare`} className={btnPrimary}>
            <Plus /> New pull request
          </AppLink>
        )}
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader>
            <span className={segmented} role="group" aria-label="Pull request state">
              <StateTab on={state === "open"} onClick={() => go("open")} state="open" label="Open" count={count(counts.open)} />
              <StateTab on={state === "merged"} onClick={() => go("merged")} state="merged" label="Merged" count={count(counts.merged)} />
              <StateTab on={state === "closed"} onClick={() => go("closed")} state="closed" label="Closed" count={count(counts.closed)} />
            </span>
          </BoxHeader>
          {all.error ? (
            <p className="px-4 py-3 text-[var(--er)]">{all.error.message}</p>
          ) : !all.data ? (
            <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
          ) : shown.length === 0 ? (
            <EmptyState
              icon={GitPullRequest}
              title={needle ? "No pull requests match" : `No ${state} pull requests`}
              description={needle ? "Try a different filter." : state === "open" ? "Push a branch and open a pull request to propose changes." : undefined}
            />
          ) : (
            shown.map((p) => (
              <div key={p.number} className="group relative flex items-start gap-3 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
                <PullDot state={pullState(p)} draft={p.draft} className="mt-[2px]" />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <AppLink href={`${base}/pull/${p.number}`} className="min-w-0 text-[14px] font-semibold leading-5 text-[var(--tx)] after:absolute after:inset-0 hover:text-[var(--lk)]">
                      {p.title}
                    </AppLink>
                    {p.draft && p.state === "open" && <span className="rounded-full border border-[var(--bd2)] px-1.5 text-[11px] leading-[18px] text-[var(--mu)]">Draft</span>}
                    {p.labels.map((l) => (
                      <LabelChip key={l.id} label={l} className="relative" />
                    ))}
                  </div>
                  <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-[var(--mu)]">
                    <span className="mono">#{p.number}</span>
                    <span>·</span>
                    <span>
                      {p.merged ? "merged" : p.state === "closed" ? "closed" : "opened"}{" "}
                      <RelativeTime date={p.merged && p.merged_at ? p.merged_at : p.state === "closed" && p.closed_at ? p.closed_at : p.created_at} /> by {p.user.username}
                    </span>
                    <span className="hidden items-center gap-1 sm:inline-flex">
                      ·
                      <span className="mono max-w-[220px] truncate rounded bg-[var(--hd)] px-1 text-[11px] group-hover:bg-[var(--hv)]">{p.head.label ?? p.head.ref}</span>
                      <ArrowRight size={11} />
                      <span className="mono rounded bg-[var(--hd)] px-1 text-[11px] group-hover:bg-[var(--hv)]">{p.base.ref}</span>
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 pt-0.5 text-xs text-[var(--mu)]">
                  {p.changes_requested > 0 ? (
                    <span className="hidden items-center gap-1 text-[var(--er)] sm:inline-flex" title="Changes requested">
                      <FileDiff size={14} /> Changes requested
                    </span>
                  ) : p.approvals > 0 ? (
                    <span className="hidden items-center gap-1 text-[var(--ok)] sm:inline-flex" title={`${p.approvals} approving reviews`}>
                      <Check size={14} /> {p.approvals} approved
                    </span>
                  ) : null}
                  {p.assignees.length > 0 && (
                    <span className="flex -space-x-1.5" title={`Assigned to ${p.assignees.map((a) => a.username).join(", ")}`}>
                      {p.assignees.slice(0, 3).map((a) => (
                        <Avatar key={a.username} username={a.username} size={20} className="ring-2 ring-[var(--pn)] group-hover:ring-[var(--hd)]" />
                      ))}
                    </span>
                  )}
                  {p.comments > 0 && (
                    <span className="inline-flex w-9 items-center justify-end gap-1" title={`${p.comments} comments`}>
                      <MessageSquare size={14} />
                      {p.comments}
                    </span>
                  )}
                </div>
              </div>
            ))
          )}
        </Box>
      </RepoBody>
    </>
  );
}

function StateTab({ on, onClick, state, label, count }: { on: boolean; onClick: () => void; state: PullFilterState; label: string; count: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={segment}>
      <PullDot state={state} size={14} />
      {label}
      <span className="mono text-[11px] text-[var(--mu)]">{count}</span>
    </button>
  );
}
