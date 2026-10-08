import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, CircleX, GitMerge, GitPullRequestClosed } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnPrimary, input, segment, segmented } from "@/components/controls";
import { RelativeTime } from "@/components/relative-time";
import { Sha } from "@/components/repo/bits";
import { repoKey } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import { defaultMergeTitle, mergeStatus, type Tone } from "@/lib/pulls";
import type { BranchProtection, MergeMethod, MergeResult, PullRequest } from "@/lib/types";
import { cn } from "@/lib/utils";

const TONE_TEXT: Record<Tone, string> = { ok: "text-[var(--ok)]", warn: "text-[var(--wn)]", error: "text-[var(--er)]" };
const TONE_BG: Record<Tone, string> = { ok: "bg-[var(--ok)]", warn: "bg-[var(--wn)]", error: "bg-[var(--er)]" };

function ToneIcon({ tone }: { tone: Tone }) {
  const Icon = tone === "ok" ? CircleCheck : tone === "warn" ? CircleAlert : CircleX;
  return <Icon size={16} strokeWidth={2} className={cn("shrink-0", TONE_TEXT[tone])} aria-hidden />;
}

/** The big round icon in the timeline gutter beside the box, and the panel itself. */
function Frame({ icon: Icon, bg, border, children }: { icon: LucideIcon; bg: string; border?: string; children: React.ReactNode }) {
  return (
    <div className="relative my-4">
      <span className={cn("absolute top-0 -left-12 hidden size-8 items-center justify-center rounded-full text-white ring-4 ring-[var(--bg)] sm:flex", bg)}>
        <Icon size={16} strokeWidth={2.25} aria-hidden />
      </span>
      <div className={cn("overflow-hidden rounded-lg border-2 bg-[var(--pn)]", border ?? "border-[var(--bd)]")}>{children}</div>
    </div>
  );
}

interface MergeBoxProps {
  owner: string;
  repo: string;
  pr: PullRequest;
  permission: string | undefined;
  protections: BranchProtection[] | undefined;
}

/** Mergeability and protection status, then the merge controls (method, commit title, merge, close) for writers. */
export function MergeBox({ owner, repo, pr, permission, protections }: MergeBoxProps) {
  const qc = useQueryClient();
  const writer = canTriage(permission);
  const [method, setMethod] = useState<MergeMethod>("merge");
  const [title, setTitle] = useState<string | null>(null);
  const shown = title ?? defaultMergeTitle(pr, method, owner);
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  // A merge moves branches and history, so everything cached for the repo is stale afterwards.
  const refresh = () => qc.invalidateQueries({ queryKey: repoKey(owner, repo) });
  const merge = useMutation({
    mutationFn: () =>
      api.put<MergeResult>(repoPath(owner, repo, `/pulls/${pr.number}/merge`), {
        merge_method: method,
        // An untouched title means "use the server default"; an edited one is sent as-is.
        ...(title !== null && title.trim() && { commit_title: title.trim() }),
        sha: pr.head.sha,
      }),
    // Also on failure: a "head/base branch was modified" error means the cached sha is stale.
    onSettled: refresh,
  });
  const state = useMutation({
    mutationFn: (to: "close" | "reopen") => api.post(repoPath(owner, repo, `/pulls/${pr.number}/${to}`)),
    onSuccess: refresh,
  });

  if (pr.merged) {
    return (
      <Frame icon={GitMerge} bg="bg-[var(--merged)]" border="border-[color-mix(in_srgb,var(--merged)_45%,var(--bd))]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-[13px]">
          <b className="text-[14px] font-semibold text-[var(--tx)]">Pull request merged</b>
          <span className="min-w-0 text-[var(--mu)]">
            into <code className="mono">{pr.base.ref}</code>
            {pr.merge_method && ` (${pr.merge_method === "squash" ? "squash" : "merge commit"})`}
            {pr.merged_by && ` by ${pr.merged_by.username}`} {pr.merged_at && <RelativeTime date={pr.merged_at} />}
          </span>
          {pr.merge_commit_sha && <Sha owner={owner} repo={repo} sha={pr.merge_commit_sha} className="ml-auto" />}
        </div>
      </Frame>
    );
  }

  if (pr.state === "closed") {
    return (
      <Frame icon={GitPullRequestClosed} bg="bg-[var(--er)]">
        <div className="flex items-center gap-2 px-4 py-3">
          <b className="text-[14px] font-semibold text-[var(--tx)]">Closed without merging</b>
          {writer && (
            <button type="button" className={cn(btn, "ml-auto")} disabled={state.isPending} onClick={() => state.mutate("reopen")}>
              Reopen pull request
            </button>
          )}
        </div>
        {state.error && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--er)]">{state.error.message}</p>}
      </Frame>
    );
  }

  const status = mergeStatus(pr, protections);
  return (
    <Frame icon={GitMerge} bg={TONE_BG[status.tone]} border={status.tone === "ok" ? "border-[color-mix(in_srgb,var(--ok)_45%,var(--bd))]" : undefined}>
      <div className="flex items-center gap-3 border-b border-[var(--bd)] px-4 py-3">
        <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-full text-white sm:hidden", TONE_BG[status.tone])}>
          <GitMerge size={16} strokeWidth={2.25} aria-hidden />
        </span>
        <div className="min-w-0">
          <b className="block truncate text-[14px] font-semibold text-[var(--tx)]">{status.headline}</b>
          <span className="block truncate text-xs text-[var(--mu)]">
            into <code className="mono">{pr.base.ref}</code> at <span className="mono text-[var(--ac)]">{pr.base.sha.slice(0, 7)}</span>
          </span>
        </div>
      </div>
      <ul>
        {status.checks.map((c) => (
          <li key={c.id} className="flex min-h-10 items-center gap-3 border-b border-[var(--bd)] px-4 py-2 text-[13px]">
            <ToneIcon tone={c.tone} />
            <span className="w-28 shrink-0 truncate font-medium text-[var(--tx)] sm:w-36">{c.label}</span>
            <span className="min-w-0 flex-1 truncate text-[var(--mu)]">{c.detail}</span>
            {c.rule && <span className="hidden shrink-0 truncate text-xs text-[var(--mu)] sm:inline">{c.rule}</span>}
          </li>
        ))}
      </ul>
      {writer && (
        <div className="flex flex-wrap items-center gap-2 bg-[var(--hd)] px-4 py-3">
          <div role="radiogroup" aria-label="Merge method" className={segmented}>
            {(["merge", "squash"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={method === m}
                onClick={() => {
                  setMethod(m);
                  setTitle(null);
                }}
                className={cn(segment, "aria-checked:bg-[var(--pn)] aria-checked:text-[var(--tx)] aria-checked:shadow-[0_1px_2px_rgb(0_0_0/0.08)]")}
              >
                {m === "merge" ? "Merge commit" : "Squash"}
              </button>
            ))}
          </div>
          <input aria-label="Commit title" value={shown} onChange={(e) => setTitle(e.target.value)} className={cn(input, "min-w-[140px] flex-1 basis-[200px]")} />
          <button type="button" className={btnPrimary} disabled={merge.isPending || merge.isSuccess} onClick={() => merge.mutate()}>
            <GitMerge />
            {merge.isPending ? "Merging…" : method === "squash" ? "Squash and merge" : "Merge pull request"}
          </button>
          <button type="button" className={btn} disabled={state.isPending} onClick={() => state.mutate("close")}>
            Close
          </button>
        </div>
      )}
      {merge.isSuccess && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--ok)]">Merged as <span className="mono">{merge.data.sha.slice(0, 7)}</span>.</p>}
      {(merge.error || state.error) && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--er)]">{(merge.error ?? state.error)!.message}</p>}
      {!writer && (
        <p className="bg-[var(--hd)] px-4 py-2.5 text-[var(--mu)]">
          Merging needs write access. <AppLink href={`${base}/pulls`} className="text-[var(--lk)] hover:underline">All pull requests</AppLink>
        </p>
      )}
    </Frame>
  );
}
