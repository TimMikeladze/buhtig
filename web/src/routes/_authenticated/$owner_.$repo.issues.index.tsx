import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ChevronDown, CircleDot, MessageSquare, Milestone, Plus, Search, Tag, X } from "lucide-react";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btnGhost, btnPrimary, input, segment, segmented } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { LabelChip } from "@/components/issues/label-chip";
import { Picker } from "@/components/issues/picker";
import { StateDot } from "@/components/issues/state-badge";
import { useAssignable, useIssueList, useLabels } from "@/components/issues/use-issues";
import { useMilestones } from "@/components/milestones/use-milestones";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { issueCountLabel, issueSearch, labelNames, parseIssueSearch, toggle } from "@/lib/issues";
import type { IssueState } from "@/lib/issues";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/issues/")({
  validateSearch: parseIssueSearch,
  component: IssuesPage,
});

const filterButton = `${btnGhost} h-7 px-2 text-xs [&_svg]:size-3`;
const activeFilter = "bg-[var(--acb)] text-[var(--ac)] hover:bg-[var(--acb)] hover:text-[var(--ac)]";

function IssuesPage() {
  const { owner, repo: name } = Route.useParams();
  const search = Route.useSearch();
  const { user } = Route.useRouteContext();
  const navigate = useNavigate();
  const { data: repo } = useRepo(owner, name);
  const state: IssueState | "all" = search.state ?? "open";
  const labels = labelNames(search.labels);
  const assignee = search.assignee;
  const milestone = search.milestone;

  const list = useIssueList(owner, name, state, labels, assignee, milestone);
  const other = useIssueList(owner, name, state === "open" ? "closed" : "open", labels, assignee, milestone);
  const allLabels = useLabels(owner, name);
  const allMilestones = useMilestones(owner, name, "all");
  const people = useAssignable(repo!, user, []);

  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const go = (next: { state?: IssueState | "all"; labels?: string[]; assignee?: string | undefined; milestone?: string | undefined }) => {
    const s = issueSearch(
      "state" in next ? next.state ?? state : state,
      next.labels ?? labels,
      "assignee" in next ? next.assignee : assignee,
      "milestone" in next ? next.milestone : milestone,
    );
    void navigate({ to: `${base}/issues` as "/", search: s as never });
  };

  const count = (q: typeof list) => (q.data ? issueCountLabel(q.data.length) : "…");
  const openQ = state === "open" ? list : other;
  const closedQ = state === "closed" ? list : other;
  const filtered = labels.length > 0 || !!assignee || !!milestone;
  const issues = list.data ?? [];
  const [query, setQuery] = useState("");

  const needle = query.trim().toLowerCase();
  const shown = needle ? issues.filter((i) => i.title.toLowerCase().includes(needle) || `#${i.number}` === needle) : issues;

  return (
    <>
      <RepoBar>
        <div className="relative min-w-0 basis-full sm:max-w-[360px] sm:flex-1 sm:basis-auto">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--mu)]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter issues by title" aria-label="Filter issues by title" className={cn(input, "pl-8")} />
        </div>
        <span className="ml-auto flex items-center gap-1">
          <AppLink href={`${base}/labels`} className={btnGhost}>
            <Tag /> <span className="hidden sm:inline">Labels</span>
          </AppLink>
          <AppLink href={`${base}/milestones`} className={btnGhost}>
            <Milestone /> <span className="hidden sm:inline">Milestones</span>
          </AppLink>
          <AppLink href={`${base}/issues/new`} className={cn(btnPrimary, "ml-1")}>
            <Plus /> New issue
          </AppLink>
        </span>
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader className="flex-wrap gap-y-1.5 overflow-visible whitespace-normal">
            <span className={segmented} role="group" aria-label="Issue state">
              <StateTab on={state === "open"} onClick={() => go({ state: "open" })} state="open" label="Open" count={count(openQ)} />
              <StateTab on={state === "closed"} onClick={() => go({ state: "closed" })} state="closed" label="Closed" count={count(closedQ)} />
            </span>
            <span className="ml-auto flex items-center gap-0.5">
              <Picker
                triggerLabel="Filter by milestone"
                filterLabel="Filter milestones"
                triggerClassName={cn(filterButton, milestone && activeFilter)}
                align="end"
                options={(allMilestones.data ?? []).map((m) => ({ key: String(m.number), label: m.title, meta: m.state === "closed" ? "closed" : undefined }))}
                selected={milestone ? [milestone] : []}
                onSelect={(k) => go({ milestone: k === milestone ? undefined : k })}
              >
                <span className="max-w-[160px] truncate">Milestone{milestone && `: ${(allMilestones.data ?? []).find((m) => String(m.number) === milestone)?.title ?? milestone}`}</span>
                <ChevronDown />
              </Picker>
              <Picker
                triggerLabel="Filter by label"
                filterLabel="Filter labels"
                triggerClassName={cn(filterButton, labels.length > 0 && activeFilter)}
                align="end"
                options={(allLabels.data ?? []).map((l) => ({ key: l.name, label: l.name, swatch: `#${l.color.replace("#", "")}` }))}
                selected={labels}
                onSelect={(k) => go({ labels: toggle(labels, k) })}
              >
                <span className="max-w-[160px] truncate">Label{labels.length > 0 && `: ${labels.join(", ")}`}</span>
                <ChevronDown />
              </Picker>
              <Picker
                triggerLabel="Filter by assignee"
                filterLabel="Filter people"
                triggerClassName={cn(filterButton, assignee && activeFilter)}
                align="end"
                options={[{ key: "none", label: "Assigned to nobody" }, ...people.map((u) => ({ key: u.username, label: u.username }))]}
                selected={assignee ? [assignee] : []}
                onSelect={(k) => go({ assignee: k === assignee ? undefined : k })}
              >
                <span className="max-w-[160px] truncate">Assignee{assignee && `: ${assignee === "none" ? "nobody" : assignee}`}</span>
                <ChevronDown />
              </Picker>
              {filtered && (
                <button type="button" className={filterButton} onClick={() => go({ labels: [], assignee: undefined, milestone: undefined })}>
                  <X /> Clear
                </button>
              )}
            </span>
          </BoxHeader>
          {list.error ? (
            <p className="px-4 py-3 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
          ) : shown.length === 0 ? (
            <EmptyState
              icon={CircleDot}
              title={needle || filtered ? "No issues match" : state === "open" ? "No open issues" : "No closed issues"}
              description={needle || filtered ? "Try a different filter." : state === "open" ? "Everything is done, or nothing has been reported yet." : "Closed issues show up here."}
            />
          ) : (
            shown.map((i) => (
              <div key={i.number} className="group relative flex items-start gap-3 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
                <StateDot state={i.state} className="mt-[2px]" />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <AppLink href={`${base}/issues/${i.number}`} className="min-w-0 text-[14px] font-semibold leading-5 text-[var(--tx)] after:absolute after:inset-0 hover:text-[var(--lk)]">
                      {i.title}
                    </AppLink>
                    {i.labels.map((l) => (
                      <LabelChip key={l.id} label={l} className="relative" />
                    ))}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-[var(--mu)]">
                    <span className="mono">#{i.number}</span>
                    <span>·</span>
                    <span className="truncate">
                      {i.state === "closed" && i.closed_at ? "closed" : "opened"} <RelativeTime date={i.state === "closed" && i.closed_at ? i.closed_at : i.created_at} /> by {i.user.username}
                    </span>
                    {i.milestone && (
                      <span className="hidden items-center gap-1 sm:inline-flex">
                        · <Milestone size={12} /> <span className="truncate">{i.milestone.title}</span>
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 pt-0.5 text-xs text-[var(--mu)]">
                  {i.assignees.length > 0 && (
                    <span className="flex -space-x-1.5" title={`Assigned to ${i.assignees.map((a) => a.username).join(", ")}`}>
                      {i.assignees.slice(0, 3).map((a) => (
                        <Avatar key={a.username} username={a.username} size={20} className="ring-2 ring-[var(--pn)] group-hover:ring-[var(--hd)]" />
                      ))}
                    </span>
                  )}
                  {i.comments > 0 && (
                    <span className="inline-flex w-9 items-center justify-end gap-1" title={`${i.comments} comments`}>
                      <MessageSquare size={14} />
                      {i.comments}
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

function StateTab({ on, onClick, state, label, count }: { on: boolean; onClick: () => void; state: "open" | "closed"; label: string; count: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={segment}>
      <StateDot state={state} size={14} />
      {label}
      <span className="mono text-[11px] text-[var(--mu)]">{count}</span>
    </button>
  );
}
