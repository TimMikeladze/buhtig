import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { CircleCheck, CircleDot, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { btn, btnPrimary, input } from "@/components/controls";
import { CommentCard, Composer, Timeline, TimelineEvent } from "@/components/issues/timeline";
import { StateBadge, StateDot } from "@/components/issues/state-badge";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
import { AssigneesSection, LabelsSection, MilestoneSection } from "@/components/issues/sidebar";
import { issuesKey, useAssignable, useComments, useIssue, useLabels } from "@/components/issues/use-issues";
import { useMilestones, useSetMilestone } from "@/components/milestones/use-milestones";
import { NotFound } from "@/components/not-found";
import { RelativeTime } from "@/components/relative-time";
import { container, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { api, ApiError, repoPath } from "@/lib/api";
import { canEditText, canTriage } from "@/lib/issues";
import type { Comment, Issue } from "@/lib/types";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/issues/$number")({
  component: IssuePage,
});

function IssuePage() {
  const { owner, repo: name, number: raw } = Route.useParams();
  const number = Number(raw);
  const valid = Number.isInteger(number) && number > 0;
  const { user } = Route.useRouteContext();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: repo } = useRepo(owner, name);
  const issue = useIssue(owner, name, valid ? number : 0);
  const comments = useComments(owner, name, valid ? number : 0);
  const labels = useLabels(owner, name);
  const milestones = useMilestones(owner, name, "all");
  const setMilestone = useSetMilestone(owner, name);
  const candidates = useAssignable(repo!, user, issue.data?.assignees ?? []);
  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState("");

  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const path = (rest = "") => repoPath(owner, name, `/issues/${number}${rest}`);
  const detailKey = [...issuesKey(owner, name), "detail", number] as const;

  /** Runs a write and refreshes everything that shows issues (this page, lists, counts). */
  const write = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => qc.invalidateQueries({ queryKey: issuesKey(owner, name) }),
  });
  const run = (fn: () => Promise<unknown>) => write.mutateAsync(fn);

  // A pull request's number opens the pull request screen.
  const isPull = issue.data?.kind === "pull";
  useEffect(() => {
    if (isPull) void navigate({ to: `${base}/pull/${number}` as "/", replace: true });
  }, [isPull, navigate, base, number]);

  if (!valid) return <NotFound />;
  if (issue.error instanceof ApiError && issue.error.isNotFound) return <NotFound />;
  if (issue.error) return <p className={cn(container, "py-6 text-[var(--er)]")}>{issue.error.message}</p>;
  if (!issue.data || isPull) return <p className={cn(container, "py-6 text-[var(--mu)]")}>Loading…</p>;

  const i: Issue = issue.data;
  const triage = canTriage(repo?.permission);
  const canEdit = canEditText(user.username, i.user.username, repo?.permission);
  const items: ({ at: string } & ({ kind: "comment"; comment: Comment } | { kind: "closed" }))[] = [
    ...(comments.data ?? []).map((c) => ({ at: c.created_at, kind: "comment" as const, comment: c })),
    ...(i.state === "closed" && i.closed_at ? [{ at: i.closed_at, kind: "closed" as const }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const patch = (body: Record<string, unknown>) => run(async () => qc.setQueryData(detailKey, await api.patch<Issue>(path(), body)));
  const toggleLabel = (n: string) => {
    const names = i.labels.map((l) => l.name);
    return run(async () => qc.setQueryData(detailKey, await api.patch<Issue>(path(), { labels: names.includes(n) ? names.filter((x) => x !== n) : [...names, n] })));
  };
  const toggleAssignee = (u: string) => {
    const names = i.assignees.map((a) => a.username);
    return run(async () => qc.setQueryData(detailKey, await api.patch<Issue>(path(), { assignees: names.includes(u) ? names.filter((x) => x !== u) : [...names, u] })));
  };
  const setState = () => run(async () => qc.setQueryData(detailKey, await api.post<Issue>(path(i.state === "open" ? "/close" : "/reopen"))));

  const saveTitle = async () => {
    if (title.trim() && title !== i.title) await patch({ title: title.trim() });
    setEditingTitle(false);
  };

  const compact = (
    <CompactBar
      actions={
        <span className="inline-flex items-center gap-1 text-xs text-[var(--mu)]" title={`${i.comments} comments`}>
          <MessageSquare size={14} /> {i.comments}
        </span>
      }
    >
      <StateDot state={i.state} />
      <CompactTitle>
        {i.title} <span className="font-normal text-[var(--mu)]">#{i.number}</span>
      </CompactTitle>
    </CompactBar>
  );

  return (
    <>
      <CollapsibleHeader compact={compact} className={cn(container, "pt-6 pb-4")}>
        {editingTitle ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void saveTitle().catch(() => undefined);
            }}
          >
            <input aria-label="Title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} className={cn(input, "h-9 min-w-[240px] flex-1 text-base")} />
            <button type="submit" className={btnPrimary} disabled={write.isPending || !title.trim()}>
              Save
            </button>
            <button type="button" className={btn} onClick={() => setEditingTitle(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <div className="flex items-start gap-3">
            <h1 className="min-w-0 flex-1 text-[22px] leading-tight font-semibold tracking-[-0.015em] [overflow-wrap:anywhere] md:text-2xl">
              {i.title} <span className="font-normal text-[var(--mu)]">#{i.number}</span>
            </h1>
            {canEdit && (
              <button type="button" className={btn} onClick={() => { setTitle(i.title); setEditingTitle(true); }}>
                <Pencil /> Edit
              </button>
            )}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13px] text-[var(--mu)]">
          <StateBadge state={i.state} />
          <span>
            <b className="font-semibold text-[var(--tx)]">{i.user.username}</b> opened this issue <RelativeTime date={i.created_at} /> · {i.comments} {i.comments === 1 ? "comment" : "comments"}
          </span>
        </div>
        {write.error && <p className="mt-2 text-[var(--er)]">{write.error.message}</p>}
      </CollapsibleHeader>
      <div className="border-t border-[var(--bd)]">
      <RepoBody className="pt-6">
        <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_256px]">
          <div className="min-w-0">
            <Timeline>
              <CommentCard
                author={i.user.username}
                createdAt={i.created_at}
                body={i.body}
                badge="author"
                canEdit={canEdit}
                onSave={(body) => patch({ body })}
              />
              {comments.error && <p className="text-[var(--er)]">{comments.error.message}</p>}
              {items.map((it) =>
                it.kind === "comment" ? (
                  <CommentCard
                    key={`c${it.comment.id}`}
                    id={`comment-${it.comment.id}`}
                    author={it.comment.user.username}
                    createdAt={it.comment.created_at}
                    updatedAt={it.comment.updated_at}
                    body={it.comment.body}
                    badge={it.comment.user.id === i.user.id ? "author" : undefined}
                    canEdit={canEditText(user.username, it.comment.user.username, repo?.permission)}
                    onSave={(body) => run(() => api.patch(path(`/comments/${it.comment.id}`), { body }))}
                    onDelete={() => run(() => api.delete(path(`/comments/${it.comment.id}`)))}
                  />
                ) : (
                  <TimelineEvent key="closed" tone="merged" icon={CircleCheck}>
                    <b className="font-semibold text-[var(--tx)]">Closed</b> this as completed <RelativeTime date={it.at} />
                  </TimelineEvent>
                ),
              )}
              <Composer
                author={user.username}
                onSubmit={(body) => run(() => api.post(path("/comments"), { body }))}
                actions={
                  canEdit && (
                    <button type="button" className={btn} disabled={write.isPending} onClick={() => void setState().catch(() => undefined)}>
                      {i.state === "open" ? <CircleCheck className="text-[var(--merged)]" /> : <CircleDot className="text-[var(--ok)]" />}
                      {i.state === "open" ? "Close issue" : "Reopen issue"}
                    </button>
                  )
                }
              />
            </Timeline>
          </div>
          <aside className="min-w-0 border-t border-[var(--bd)] pt-6 md:border-0 md:pt-0">
            <div>
              <AssigneesSection assignees={i.assignees} candidates={candidates} canEdit={triage} onToggle={(u) => void toggleAssignee(u).catch(() => undefined)} />
              <MilestoneSection
                milestone={i.milestone}
                all={milestones.data ?? []}
                canEdit={triage}
                onSet={(n) => void run(() => setMilestone.mutateAsync({ number, milestone: n })).catch(() => undefined)}
                href={i.milestone ? `${base}/issues?milestone=${i.milestone.number}&state=all` : undefined}
                manageHref={`${base}/milestones`}
              />
              <LabelsSection
                labels={i.labels}
                all={labels.data ?? []}
                canEdit={triage}
                onToggle={(n) => void toggleLabel(n).catch(() => undefined)}
                manageHref={`${base}/labels`}
                chipHref={(l) => `${base}/issues?labels=${encodeURIComponent(l.name)}`}
              />
            </div>
          </aside>
        </div>
      </RepoBody>
      </div>
    </>
  );
}
