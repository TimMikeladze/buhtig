import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { btnPrimary, input } from "@/components/controls";
import { MarkdownEditor } from "@/components/issues/editor";
import { Box, BoxHeader } from "@/components/repo/bits";
import { api, repoPath } from "@/lib/api";
import type { PullRequest } from "@/lib/types";
import { pullsKey } from "./use-pulls";

interface OpenPullFormProps {
  owner: string;
  repo: string;
  base: string;
  head: string;
  /** Suggested title (the only commit's subject, or the branch name). */
  suggestedTitle: string;
}

/** Title and description for a new pull request from `head` into `base`; on success goes to the new conversation. */
export function OpenPullForm({ owner, repo, base, head, suggestedTitle }: OpenPullFormProps) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const shown = title ?? suggestedTitle;

  const open = useMutation({
    mutationFn: () => api.post<PullRequest>(repoPath(owner, repo, "/pulls"), { title: shown.trim(), body, head, base, draft }),
    onSuccess: async (pr) => {
      await qc.invalidateQueries({ queryKey: pullsKey(owner, repo) });
      await navigate({ to: `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${pr.number}` as "/" });
    },
  });

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Open a pull request</b>
        <span className="ml-auto hidden truncate sm:inline">
          {head} → {base}
        </span>
      </BoxHeader>
      <form
        className="grid gap-2 p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (shown.trim() && !open.isPending) open.mutate();
        }}
      >
        <input aria-label="Title" value={shown} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className={input} maxLength={1000} />
        <MarkdownEditor label="Description" value={body} onChange={setBody} placeholder="Describe the change (markdown)" disabled={open.isPending} minRows={4} />
        {open.error && <p className="text-[var(--er)]">{open.error.message}</p>}
        <div className="flex flex-wrap items-center gap-3 justify-end">
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--mu)]">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Create as draft
          </label>
          <button type="submit" className={btnPrimary} disabled={open.isPending || !shown.trim()}>
            {open.isPending ? "Opening…" : draft ? "Create draft pull request" : "Create pull request"}
          </button>
        </div>
      </form>
    </Box>
  );
}
