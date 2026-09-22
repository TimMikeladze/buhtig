import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { btnPrimary } from "@/components/controls";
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

const filterButton = "inline-flex items-center gap-1 text-[var(--mu)] hover:text-[var(--tx)]";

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

  return (
    <>
      <RepoBar>
        <span className="ml-auto" />
        <AppLink href={`${base}/labels`} className="inline-flex h-[22px] items-center px-1 text-[var(--mu)] hover:text-[var(--tx)]">
          Labels
        </AppLink>
        <AppLink href={`${base}/milestones`} className="inline-flex h-[22px] items-center px-1 text-[var(--mu)] hover:text-[var(--tx)]">
          Milestones
        </AppLink>
        <AppLink href={`${base}/projects`} className="inline-flex h-[22px] items-center px-1 text-[var(--mu)] hover:text-[var(--tx)]">
          Projects
        </AppLink>
        <AppLink href={`${base}/issues/new`} className={btnPrimary}>
          New issue
        </AppLink>
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader className="gap-3.5">
            <StateTab on={state === "open"} onClick={() => go({ state: "open" })} state="open" text={`${count(openQ)} Open`} />
            <StateTab on={state === "closed"} onClick={() => go({ state: "closed" })} state="closed" text={`${count(closedQ)} Closed`} />
            <span className="ml-auto flex items-center gap-3.5">
              <Picker
                triggerLabel="Filter by milestone"
                filterLabel="Filter milestones"
                triggerClassName={cn(filterButton, milestone && "font-semibold text-[var(--tx)]")}
                align="end"
                options={(allMilestones.data ?? []).map((m) => ({ key: String(m.number), label: m.title, meta: m.state === "closed" ? "closed" : undefined }))}
                selected={milestone ? [milestone] : []}
                onSelect={(k) => go({ milestone: k === milestone ? undefined : k })}
              >
                Milestone{milestone && `: ${(allMilestones.data ?? []).find((m) => String(m.number) === milestone)?.title ?? milestone}`} ▾
              </Picker>
              <Picker
                triggerLabel="Filter by label"
                filterLabel="Filter labels"
                triggerClassName={cn(filterButton, labels.length > 0 && "font-semibold text-[var(--tx)]")}
                align="end"
                options={(allLabels.data ?? []).map((l) => ({ key: l.name, label: l.name, swatch: `#${l.color.replace("#", "")}` }))}
                selected={labels}
                onSelect={(k) => go({ labels: toggle(labels, k) })}
              >
                Label{labels.length > 0 && `: ${labels.join(", ")}`} ▾
              </Picker>
              <Picker
                triggerLabel="Filter by assignee"
                filterLabel="Filter people"
                triggerClassName={cn(filterButton, assignee && "font-semibold text-[var(--tx)]")}
                align="end"
                options={[{ key: "none", label: "Assigned to nobody" }, ...people.map((u) => ({ key: u.username, label: u.username }))]}
                selected={assignee ? [assignee] : []}
                onSelect={(k) => go({ assignee: k === assignee ? undefined : k })}
              >
                Assignee{assignee && `: ${assignee === "none" ? "nobody" : assignee}`} ▾
              </Picker>
              {filtered && (
                <button type="button" className={filterButton} onClick={() => go({ labels: [], assignee: undefined, milestone: undefined })}>
                  clear
                </button>
              )}
            </span>
          </BoxHeader>
          {list.error ? (
            <p className="px-2.5 py-2 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : issues.length === 0 ? (
            <p className="px-2.5 py-3 text-[var(--mu)]">
              {filtered ? "No issues match these filters." : state === "open" ? "No open issues." : "No closed issues."}
            </p>
          ) : (
            issues.map((i) => (
              <div key={i.number} className="grid min-h-[36px] grid-cols-[7px_minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
                <StateDot state={i.state} />
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <AppLink href={`${base}/issues/${i.number}`} className="min-w-0 truncate font-semibold text-[var(--tx)] hover:text-[var(--lk)]">
                      {i.title}
                    </AppLink>
                    <span className="hidden shrink-0 gap-1 sm:flex">
                      {i.labels.map((l) => (
                        <LabelChip key={l.id} label={l} />
                      ))}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--mu)]">
                    <span className="truncate">
                      #{i.number} · {i.user.username} · {i.state === "closed" && i.closed_at ? "closed" : "opened"} <RelativeTime date={i.state === "closed" && i.closed_at ? i.closed_at : i.created_at} />
                      {i.assignees.length > 0 && ` · → ${i.assignees.map((a) => a.username).join(", ")}`}
                      {i.milestone && ` · ◈ ${i.milestone.title}`}
                    </span>
                    <span className="flex shrink-0 gap-1 sm:hidden">
                      {i.labels.map((l) => (
                        <LabelChip key={l.id} label={l} />
                      ))}
                    </span>
                  </div>
                </div>
                <span className="flex items-center gap-1 text-[11px] text-[var(--mu)]" title={`${i.comments} comments`}>
                  {i.comments > 0 && (
                    <>
                      <MessageSquare size={12} strokeWidth={1.5} />
                      {i.comments}
                    </>
                  )}
                </span>
              </div>
            ))
          )}
        </Box>
      </RepoBody>
    </>
  );
}

function StateTab({ on, onClick, state, text }: { on: boolean; onClick: () => void; state: "open" | "closed"; text: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("inline-flex items-center gap-[5px] text-[var(--mu)] hover:text-[var(--tx)]", on && "font-semibold text-[var(--tx)]")}>
      <StateDot state={state} />
      {text}
    </button>
  );
}
