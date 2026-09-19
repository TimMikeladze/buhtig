import { Avatar } from "@/components/avatar";
import { Markdown } from "@/components/markdown";
import { RelativeTime } from "@/components/relative-time";
import { REVIEW_LABEL } from "@/lib/pulls";
import type { Review } from "@/lib/types";
import { cn } from "@/lib/utils";

const BORDER = { APPROVED: "border-[var(--ok)]", CHANGES_REQUESTED: "border-[var(--er)]", COMMENTED: "border-[var(--bd)]" } as const;
const VERB = { APPROVED: "text-[var(--ok)]", CHANGES_REQUESTED: "text-[var(--er)]", COMMENTED: "text-[var(--mu)]" } as const;

/** A submitted review with a summary: border colour carries the verdict. */
export function ReviewCard({ review, id }: { review: Review; id?: string }) {
  return (
    <div id={id} className={cn("relative -ml-5 my-1.5 overflow-hidden rounded border bg-[var(--pn)]", BORDER[review.state])}>
      <div className="flex items-center gap-1.5 border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 py-[3px] whitespace-nowrap text-[var(--mu)]">
        <Avatar username={review.user.username} className="size-[14px] shrink-0 text-[9px]" />
        <b className="min-w-0 truncate font-semibold text-[var(--tx)]">{review.user.username}</b>
        <b className={cn("font-semibold", VERB[review.state])}>{REVIEW_LABEL[review.state]}</b>
        <RelativeTime date={review.submitted_at} />
        <span className="ml-auto hidden text-[10px] sm:inline">on <span className="text-[var(--ac)]">{review.commit_sha.slice(0, 7)}</span></span>
      </div>
      <div className="px-2.5 py-1.5">
        <Markdown content={review.body} className="prose-md" />
      </div>
    </div>
  );
}
