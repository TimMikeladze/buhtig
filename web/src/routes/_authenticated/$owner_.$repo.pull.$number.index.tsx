import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btn } from "@/components/controls";
import { AssigneesSection, LabelsSection } from "@/components/issues/sidebar";
import { GearIcon, Picker, SideSection, gearButton } from "@/components/issues/picker";
import { CommentCard, Composer, Timeline, TimelineEvent } from "@/components/issues/timeline";
import { useAssignable, useLabels } from "@/components/issues/use-issues";
import { MergeBox } from "@/components/pulls/merge-box";
import { ReviewBox } from "@/components/pulls/review-box";
import { ReviewCard } from "@/components/pulls/review-card";
import { pullsKey, useProtections, usePull, usePullComments, usePullReviews } from "@/components/pulls/use-pulls";
import { RelativeTime } from "@/components/relative-time";
import { Box, Dot } from "@/components/repo/bits";
import { useRepo } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canEditText, canTriage } from "@/lib/issues";
import { REVIEW_LABEL, reviewerStandings } from "@/lib/pulls";
import type { Comment, Review } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pull/$number/")({
  component: ConversationPage,
});

type Item = { at: string } & (
  | { kind: "comment"; comment: Comment }
  | { kind: "review"; review: Review }
  | { kind: "closed" }
  | { kind: "merged" }
);

function ConversationPage() {
  const { owner, repo: name, number: raw } = Route.useParams();
  const number = Number(raw);
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const { data: repo } = useRepo(owner, name);
  const pull = usePull(owner, name, number);
  const comments = usePullComments(owner, name, number);
  const reviews = usePullReviews(owner, name, number);
  const labels = useLabels(owner, name);
  const protections = useProtections(owner, name, repo?.permission === "admin");
  const candidates = useAssignable(repo!, user, pull.data?.assignees ?? []);

  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  // Labels and assignees live on the shared issue row, so they're edited through the issues endpoint.
  const edit = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(repoPath(owner, name, `/issues/${number}`), body),
    onSuccess: () => qc.invalidateQueries({ queryKey: pullsKey(owner, name) }),
  });
  const write = async (fn: () => Promise<unknown>) => {
    await fn();
    await qc.invalidateQueries({ queryKey: pullsKey(owner, name) });
  };

  if (!pull.data) return <p className="text-[var(--mu)]">Loading…</p>;
  const pr = pull.data;
  const permission = repo?.permission;
  const triage = canTriage(permission);
  const canEdit = canEditText(user.username, pr.user.username, permission);

  const items: Item[] = [
    ...(comments.data ?? []).map((c): Item => ({ at: c.created_at, kind: "comment", comment: c })),
    ...(reviews.data ?? []).map((r): Item => ({ at: r.submitted_at, kind: "review", review: r })),
    ...(pr.merged && pr.merged_at ? [{ at: pr.merged_at, kind: "merged" } as Item] : pr.state === "closed" && pr.closed_at ? [{ at: pr.closed_at, kind: "closed" } as Item] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const standings = reviewerStandings(reviews.data ?? []);
  const participants = [...new Set([pr.user.username, ...items.flatMap((i) => (i.kind === "comment" ? [i.comment.user.username] : i.kind === "review" ? [i.review.user.username] : []))])];
  const names = (list: { username: string }[]) => list.map((u) => u.username);
  const editError = edit.error?.message;

  return (
    <div className="grid gap-3.5 md:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0">
        <Timeline rail={false}>
          <CommentCard
            author={pr.user.username}
            createdAt={pr.created_at}
            body={pr.body}
            badge="author"
            canEdit={canEdit}
            onSave={(body) => write(() => api.patch(repoPath(owner, name, `/pulls/${number}`), { body }))}
          />
          {(comments.error || reviews.error) && <p className="text-[var(--er)]">{(comments.error ?? reviews.error)!.message}</p>}
          {items.map((it) => {
            if (it.kind === "comment") {
              const c = it.comment;
              return (
                <CommentCard
                  key={`c${c.id}`}
                  id={`comment-${c.id}`}
                  author={c.user.username}
                  createdAt={c.created_at}
                  updatedAt={c.updated_at}
                  body={c.body}
                  badge={c.user.id === pr.user.id ? "author" : undefined}
                  canEdit={canEditText(user.username, c.user.username, permission)}
                  onSave={(body) => write(() => api.patch(repoPath(owner, name, `/issues/${number}/comments/${c.id}`), { body }))}
                  onDelete={() => write(() => api.delete(repoPath(owner, name, `/issues/${number}/comments/${c.id}`)))}
                />
              );
            }
            if (it.kind === "review") {
              const r = it.review;
              return r.body.trim() ? (
                <ReviewCard key={`r${r.id}`} review={r} id={`review-${r.id}`} />
              ) : (
                <TimelineEvent key={`r${r.id}`} tone={r.state === "APPROVED" ? "ok" : r.state === "CHANGES_REQUESTED" ? "error" : "warn"}>
                  <b className="font-semibold text-[var(--tx)]">{r.user.username}</b> {REVIEW_LABEL[r.state]} <RelativeTime date={r.submitted_at} />
                </TimelineEvent>
              );
            }
            return (
              <TimelineEvent key={it.kind} tone={it.kind === "merged" ? "merged" : "error"}>
                <b className="font-semibold text-[var(--tx)]">{it.kind === "merged" ? "Merged" : "Closed"}</b>
                {it.kind === "merged" && pr.merged_by && ` by ${pr.merged_by.username}`} <RelativeTime date={it.at} />
              </TimelineEvent>
            );
          })}
        </Timeline>
        <MergeBox owner={owner} repo={name} pr={pr} permission={permission} protections={protections.data} />
        {pr.state === "open" && <ReviewBox owner={owner} repo={name} number={number} permission={permission} isAuthor={pr.user.username === user.username} />}
        <Timeline>
          <Composer
            author={user.username}
            onSubmit={(body) => write(() => api.post(repoPath(owner, name, `/pulls/${number}/comments`), { body }))}
            actions={
              canEdit &&
              pr.state === "open" && (
                <>
                  <button
                    type="button"
                    className={btn}
                    onClick={() => void write(() => api.patch(repoPath(owner, name, `/pulls/${number}`), { draft: !pr.draft })).catch(() => undefined)}
                  >
                    {pr.draft ? "Ready for review" : "Convert to draft"}
                  </button>
                  <button type="button" className={btn} onClick={() => void write(() => api.post(repoPath(owner, name, `/pulls/${number}/close`))).catch(() => undefined)}>
                    Close pull request
                  </button>
                </>
              )
            }
          />
        </Timeline>
      </div>
      <aside className="mt-1.5 min-w-0">
        <Box>
          <SideSection
            title="Reviewers"
            action={
              triage && (
                <Picker
                  triggerLabel="Request reviewers"
                  filterLabel="Filter people"
                  triggerClassName={gearButton}
                  align="end"
                  options={candidates.filter((u) => u.username !== pr.user.username).map((u) => ({ key: u.username, label: u.username }))}
                  selected={pr.requested_reviewers}
                  onSelect={(name) => {
                    const path = repoPath(owner, name, `/pulls/${number}/requested_reviewers`);
                    const has = pr.requested_reviewers.includes(name);
                    void write(() => (has ? api.delete(path, { body: { reviewers: [name] } }) : api.post(path, { reviewers: [name] }))).catch(() => undefined);
                  }}
                >
                  <GearIcon />
                </Picker>
              )
            }
          >
            {pr.requested_reviewers.length > 0
              ? pr.requested_reviewers.map((name) => (
                  <div key={name} className="flex items-center gap-1.5 py-[2px]">
                    <Avatar username={name} className="size-[14px] text-[9px]" />
                    <span className="min-w-0 flex-1 truncate text-[var(--tx)]">{name}</span>
                    <span className="shrink-0 text-[11px] text-[var(--mu)]">awaiting review</span>
                  </div>
                ))
              : standings.length === 0 && <p className="text-[var(--mu)]">No reviews yet</p>}
            {standings.length > 0 && (
              <div className="mt-1.5 border-t border-[var(--bd)] pt-1.5">
                {standings.map((s) => (
                  <div key={s.username} className="flex items-center gap-1.5 py-[2px]">
                    <Avatar username={s.username} className="size-[14px] text-[9px]" />
                    <span className="min-w-0 flex-1 truncate text-[var(--tx)]">{s.username}</span>
                    <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--mu)]">
                      <Dot tone={s.state === "approved" ? "ok" : s.state === "changes_requested" ? "error" : "warn"} />
                      {s.state === "approved" ? "approved" : s.state === "changes_requested" ? "changes requested" : "commented"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </SideSection>
          <AssigneesSection
            assignees={pr.assignees}
            candidates={candidates}
            canEdit={triage}
            onToggle={(u) => edit.mutate({ assignees: names(pr.assignees).includes(u) ? names(pr.assignees).filter((x) => x !== u) : [...names(pr.assignees), u] })}
          />
          <LabelsSection
            labels={pr.labels}
            all={labels.data ?? []}
            canEdit={triage}
            onToggle={(n) => edit.mutate({ labels: pr.labels.some((l) => l.name === n) ? pr.labels.filter((l) => l.name !== n).map((l) => l.name) : [...pr.labels.map((l) => l.name), n] })}
            manageHref={`${base}/labels`}
            chipHref={(l) => `${base}/issues?labels=${encodeURIComponent(l.name)}`}
          />
          <SideSection title={`Participants ${participants.length}`}>
            <div className="flex flex-wrap gap-1">
              {participants.map((p) => (
                <span key={p} title={p}>
                  <Avatar username={p} className="size-[14px] text-[9px]" />
                </span>
              ))}
            </div>
          </SideSection>
          <SideSection title="Branches">
            <p className="truncate text-[var(--mu)]">
              {pr.head.repo && pr.head.repo !== `${owner}/${name}` ? (
                <>
                  <AppLink href={`/${pr.head.repo}`} className="font-semibold text-[var(--lk)]">
                    {pr.head.label}
                  </AppLink>{" "}
                  → {pr.base.ref}
                </>
              ) : (
                <>
                  <AppLink href={`${base}/tree/${pr.head.ref.split("/").map(encodeURIComponent).join("/")}`} className="text-[var(--lk)]">
                    {pr.head.ref}
                  </AppLink>{" "}
                  → {pr.base.ref}
                </>
              )}
            </p>
          </SideSection>
        </Box>
        {editError && <p className="text-[var(--er)]">{editError}</p>}
      </aside>
    </div>
  );
}
