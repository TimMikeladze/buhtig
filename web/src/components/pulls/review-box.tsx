import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, FileDiff, MessageSquare } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import { btnPrimary } from "@/components/controls";
import { MarkdownEditor } from "@/components/issues/editor";
import { api, repoPath } from "@/lib/api";
import { canReview } from "@/lib/pulls";
import type { Review, ReviewEvent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { pullsKey } from "./use-pulls";

const OPTIONS: { event: ReviewEvent; label: string; hint: string; icon: LucideIcon; color: string }[] = [
  { event: "COMMENT", label: "Comment", hint: "General feedback", icon: MessageSquare, color: "var(--mu)" },
  { event: "APPROVE", label: "Approve", hint: "Counts toward required approvals", icon: Check, color: "var(--ok)" },
  { event: "REQUEST_CHANGES", label: "Request changes", hint: "Blocks merge until you approve", icon: FileDiff, color: "var(--er)" },
];

interface ReviewBoxProps {
  owner: string;
  repo: string;
  number: number;
  permission: string | undefined;
  isAuthor: boolean;
  className?: string;
  /** Show the eye icon in a timeline's avatar gutter (only inside `Timeline`). */
  gutter?: boolean;
}

/** Finish a review: optional summary, comment / approve / request changes. The server enforces who may do what; the form only disables what it knows will fail. */
export function ReviewBox({ owner, repo, number, permission, isAuthor, className, gutter = false }: ReviewBoxProps) {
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
    <div className={cn("relative my-4", className)}>
      {gutter && <span className="absolute top-0 -left-12 hidden size-8 items-center justify-center rounded-full border border-[var(--bd2)] bg-[var(--hd)] text-[var(--mu)] ring-4 ring-[var(--bg)] sm:flex">
        <Eye size={16} aria-hidden />
      </span>}
      <div className="overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
        <div className="flex min-h-10 items-center border-b border-[var(--bd)] bg-[var(--hd)] px-4 py-2">
          <b className="text-[14px] font-semibold text-[var(--tx)]">Finish your review</b>
        </div>
        <form
          className="p-3 sm:p-4"
          onSubmit={(e) => {
            e.preventDefault();
            setDone(null);
            if (!disabled) submit.mutate();
          }}
        >
          <MarkdownEditor label="Review summary" value={body} onChange={setBody} placeholder="Leave a summary (optional for approvals)" disabled={submit.isPending} minRows={3} />
          <fieldset className="mt-3 grid gap-2 sm:grid-cols-3" disabled={submit.isPending}>
            <legend className="sr-only">Review type</legend>
            {OPTIONS.map((o) => {
              const allowed = canReview(o.event, permission, isAuthor);
              const on = event === o.event;
              const Icon = o.icon;
              return (
                <label
                  key={o.event}
                  className={cn(
                    "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                    on ? "border-[var(--ac)] bg-[var(--acb)]" : "border-[var(--bd)] hover:border-[var(--bd2)] hover:bg-[var(--hd)]",
                    allowed ? "cursor-pointer" : "cursor-not-allowed opacity-50",
                  )}
                >
                  <input type="radio" name={group} checked={on} disabled={!allowed} onChange={() => setEvent(o.event)} className="mt-0.5 accent-[var(--ac)]" />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold text-[var(--tx)]">
                      <Icon size={14} strokeWidth={2.25} style={{ color: o.color }} aria-hidden />
                      {o.label}
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--mu)]">{!allowed && o.event !== "COMMENT" ? (isAuthor ? "Not on your own pull request" : "Needs write access") : o.hint}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          {submit.error && <p className="mt-2 text-[var(--er)]">{submit.error.message}</p>}
          {done && !submit.error && (
            <p role="status" className="mt-2 text-[var(--ok)]">
              {done}
            </p>
          )}
          <div className="mt-3 flex justify-end">
            <button type="submit" className={btnPrimary} disabled={disabled}>
              {submit.isPending ? "Submitting…" : "Submit review"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
