import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, X } from "lucide-react";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnPrimary, input } from "@/components/controls";
import { RelativeTime } from "@/components/relative-time";
import { Box, BoxHeader, Sha } from "@/components/repo/bits";
import { repoKey } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import { defaultMergeTitle, mergeStatus, type Tone } from "@/lib/pulls";
import type { BranchProtection, MergeMethod, MergeResult, PullRequest } from "@/lib/types";
import { cn } from "@/lib/utils";

const TONE_TEXT: Record<Tone, string> = { ok: "text-[var(--ok)]", warn: "text-[var(--wn)]", error: "text-[var(--er)]" };

function ToneIcon({ tone }: { tone: Tone }) {
  const Icon = tone === "ok" ? Check : tone === "warn" ? CircleAlert : X;
  return <Icon size={13} strokeWidth={1.75} className={cn("shrink-0", TONE_TEXT[tone])} aria-hidden />;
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
      <Box>
        <BoxHeader className="text-[var(--tx)]">
          <Check size={13} strokeWidth={1.75} className="shrink-0 text-[#8a5cf6]" aria-hidden />
          <b className="font-semibold">Merged</b>
          <span className="min-w-0 truncate text-[var(--mu)]">
            into {pr.base.ref}
            {pr.merge_method && ` (${pr.merge_method === "squash" ? "squash" : "merge commit"})`}
            {pr.merged_by && ` by ${pr.merged_by.username}`} {pr.merged_at && <RelativeTime date={pr.merged_at} />}
          </span>
          {pr.merge_commit_sha && <Sha owner={owner} repo={repo} sha={pr.merge_commit_sha} className="ml-auto" />}
        </BoxHeader>
      </Box>
    );
  }

  if (pr.state === "closed") {
    return (
      <Box>
        <BoxHeader className="text-[var(--tx)]">
          <X size={13} strokeWidth={1.75} className="shrink-0 text-[var(--er)]" aria-hidden />
          <b className="font-semibold">Closed without merging</b>
          {writer && (
            <button type="button" className={cn(btn, "ml-auto")} disabled={state.isPending} onClick={() => state.mutate("reopen")}>
              Reopen
            </button>
          )}
        </BoxHeader>
        {state.error && <p className="px-2.5 py-1.5 text-[var(--er)]">{state.error.message}</p>}
      </Box>
    );
  }

  const status = mergeStatus(pr, protections);
  return (
    <Box>
      <BoxHeader className="text-[var(--tx)]">
        <ToneIcon tone={status.tone} />
        <b className="min-w-0 truncate font-semibold">{status.headline}</b>
        <span className="ml-auto hidden shrink-0 text-[var(--mu)] sm:inline">
          base {pr.base.ref} @ <span className="text-[var(--ac)]">{pr.base.sha.slice(0, 7)}</span>
        </span>
      </BoxHeader>
      {status.checks.map((c) => (
        <div key={c.id} className="grid min-h-[22px] grid-cols-[13px_112px_minmax(0,1fr)] items-center gap-2 border-b border-[var(--bd)] px-2.5 last:border-b-0 sm:grid-cols-[13px_140px_minmax(0,1fr)_auto]">
          <ToneIcon tone={c.tone} />
          <span className="truncate">{c.label}</span>
          <span className="truncate text-[var(--mu)]">{c.detail}</span>
          {c.rule && <span className="hidden truncate text-[10px] text-[var(--mu)] sm:inline">{c.rule}</span>}
        </div>
      ))}
      {writer && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 border-t border-[var(--bd)] px-2.5 py-2">
          <div role="radiogroup" aria-label="Merge method" className="flex h-[22px] shrink-0 overflow-hidden rounded-[3px] border border-[var(--bd)] bg-[var(--pn)] [&>*+*]:border-l [&>*+*]:border-[var(--bd)]">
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
                className={cn("px-2 leading-[18px] text-[var(--mu)] hover:text-[var(--tx)]", "border-b-2 border-transparent", method === m && "border-[var(--ac)] font-semibold text-[var(--tx)]")}
              >
                {m === "merge" ? "Merge commit" : "Squash"}
              </button>
            ))}
          </div>
          <input aria-label="Commit title" value={shown} onChange={(e) => setTitle(e.target.value)} className={cn(input, "min-w-[140px] flex-1 basis-[180px]")} />
          <button type="button" className={btnPrimary} disabled={merge.isPending || merge.isSuccess} onClick={() => merge.mutate()}>
            {merge.isPending ? "Merging…" : method === "squash" ? "Squash and merge" : "Merge pull request"}
          </button>
          <button type="button" className={btn} disabled={state.isPending} onClick={() => state.mutate("close")}>
            Close
          </button>
        </div>
      )}
      {merge.isSuccess && <p className="border-t border-[var(--bd)] px-2.5 py-1.5 text-[var(--ok)]">Merged as {merge.data.sha.slice(0, 7)}.</p>}
      {(merge.error || state.error) && <p className="border-t border-[var(--bd)] px-2.5 py-1.5 text-[var(--er)]">{(merge.error ?? state.error)!.message}</p>}
      {!writer && (
        <p className="border-t border-[var(--bd)] px-2.5 py-1.5 text-[var(--mu)]">
          Merging needs write access. <AppLink href={`${base}/pulls`} className="text-[var(--lk)]">All pull requests</AppLink>
        </p>
      )}
    </Box>
  );
}
