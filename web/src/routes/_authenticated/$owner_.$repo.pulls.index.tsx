import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { btnPrimary } from "@/components/controls";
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

  return (
    <>
      <RepoBar>
        <span className="ml-auto" />
        {canTriage(repo?.permission) && (
          <AppLink href={`${base}/compare`} className={btnPrimary}>
            New pull request
          </AppLink>
        )}
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader className="gap-3.5">
            <StateTab on={state === "open"} onClick={() => go("open")} state="open" text={`${count(counts.open)} Open`} />
            <StateTab on={state === "merged"} onClick={() => go("merged")} state="merged" text={`${count(counts.merged)} Merged`} />
            <StateTab on={state === "closed"} onClick={() => go("closed")} state="closed" text={`${count(counts.closed)} Closed`} />
          </BoxHeader>
          {all.error ? (
            <p className="px-2.5 py-2 text-[var(--er)]">{all.error.message}</p>
          ) : !all.data ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : pulls.length === 0 ? (
            <p className="px-2.5 py-3 text-[var(--mu)]">No {state} pull requests.</p>
          ) : (
            pulls.map((p) => (
              <div key={p.number} className="grid min-h-[36px] grid-cols-[7px_minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
                <PullDot state={pullState(p)} />
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <AppLink href={`${base}/pull/${p.number}`} className="min-w-0 truncate font-semibold text-[var(--tx)] hover:text-[var(--lk)]">
                      {p.title}
                    </AppLink>
                    <span className="hidden shrink-0 gap-1 sm:flex">
                      {p.labels.map((l) => (
                        <LabelChip key={l.id} label={l} />
                      ))}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--mu)]">
                    <span className="truncate">
                      #{p.number} · {p.user.username} · {p.merged ? "merged" : p.state === "closed" ? "closed" : p.draft ? "draft" : "opened"}{" "}
                      <RelativeTime date={p.merged && p.merged_at ? p.merged_at : p.state === "closed" && p.closed_at ? p.closed_at : p.created_at} /> · {p.head.label ?? p.head.ref} → {p.base.ref}
                    </span>
                  </div>
                </div>
                <span className="flex items-center gap-2.5 text-[11px] text-[var(--mu)]">
                  {p.changes_requested > 0 ? (
                    <span className="text-[var(--er)]">changes requested</span>
                  ) : p.approvals > 0 ? (
                    <span className="text-[var(--ok)]">✓ {p.approvals} approved</span>
                  ) : null}
                  {p.comments > 0 && (
                    <span className="flex items-center gap-1" title={`${p.comments} comments`}>
                      <MessageSquare size={12} strokeWidth={1.5} />
                      {p.comments}
                    </span>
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

function StateTab({ on, onClick, state, text }: { on: boolean; onClick: () => void; state: PullFilterState; text: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("inline-flex items-center gap-[5px] text-[var(--mu)] hover:text-[var(--tx)]", on && "font-semibold text-[var(--tx)]")}>
      <PullDot state={state} />
      {text}
    </button>
  );
}
