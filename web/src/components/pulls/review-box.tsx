import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { btnPrimary } from "@/components/controls";
import { MarkdownEditor } from "@/components/issues/editor";
import { Box, BoxHeader } from "@/components/repo/bits";
import { api, repoPath } from "@/lib/api";
import { canReview } from "@/lib/pulls";
import type { Review, ReviewEvent } from "@/lib/types";
import { pullsKey } from "./use-pulls";

const OPTIONS: { event: ReviewEvent; label: string; hint: string }[] = [
  { event: "COMMENT", label: "Comment", hint: "general feedback" },
  { event: "APPROVE", label: "Approve", hint: "counts toward required approvals" },
  { event: "REQUEST_CHANGES", label: "Request changes", hint: "blocks merge until you approve" },
];

interface ReviewBoxProps {
  owner: string;
  repo: string;
  number: number;
  permission: string | undefined;
  isAuthor: boolean;
  className?: string;
}

/** Finish a review: optional summary, comment / approve / request changes. The server enforces who may do what; the form only disables what it knows will fail. */
export function ReviewBox({ owner, repo, number, permission, isAuthor, className }: ReviewBoxProps) {
  const qc = useQueryClient();
  const group = useId();
  const [event, setEvent] = useState<ReviewEvent>("COMMENT");
  const [body, setBody] = useState("");
  const [done, setDone] = useState<string | null>(null);

  const submit = useMutation({
    mutationFn: () => api.post<Review>(repoPath(owner, repo, `/pulls/${number}/reviews`), { event, body }),
    onSuccess: async (review) => {
      setBody("");
      setDone(review.state === "APPROVED" ? "You approved these changes." : review.state === "CHANGES_REQUESTED" ? "You requested changes." : "Review submitted.");
      await qc.invalidateQueries({ queryKey: pullsKey(owner, repo) });
    },
  });
  const needsBody = event !== "APPROVE";
  const disabled = submit.isPending || (needsBody && !body.trim());

  return (
    <Box className={className}>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Finish your review</b>
      </BoxHeader>
      <form
        className="p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          setDone(null);
          if (!disabled) submit.mutate();
        }}
      >
        <MarkdownEditor label="Review summary" value={body} onChange={setBody} placeholder="Summary (optional for approvals, markdown)" disabled={submit.isPending} minRows={3} />
        <fieldset className="mt-2 grid gap-0.5" disabled={submit.isPending}>
          <legend className="sr-only">Review type</legend>
          {OPTIONS.map((o) => {
            const allowed = canReview(o.event, permission, isAuthor);
            return (
              <label key={o.event} className={allowed ? "flex cursor-pointer items-center gap-1.5" : "flex items-center gap-1.5 opacity-50"}>
                <input type="radio" name={group} checked={event === o.event} disabled={!allowed} onChange={() => setEvent(o.event)} className="accent-[var(--ac)]" />
                <b className="font-semibold text-[var(--tx)]">{o.label}</b>
                <span className="min-w-0 truncate text-[11px] text-[var(--mu)]">{!allowed && o.event !== "COMMENT" ? (isAuthor ? "not on your own pull request" : "needs write access") : o.hint}</span>
              </label>
            );
          })}
        </fieldset>
        {submit.error && <p className="mt-1.5 text-[var(--er)]">{submit.error.message}</p>}
        {done && !submit.error && (
          <p role="status" className="mt-1.5 text-[var(--ok)]">
            {done}
          </p>
        )}
        <div className="mt-2 flex justify-end">
          <button type="submit" className={btnPrimary} disabled={disabled}>
            {submit.isPending ? "Submitting…" : "Submit review"}
          </button>
        </div>
      </form>
    </Box>
  );
}
