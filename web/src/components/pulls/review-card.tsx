import { Check, Eye, FileDiff } from "lucide-react";
import { CardHeader, TimelineCard } from "@/components/issues/timeline";
import { Markdown } from "@/components/markdown";
import { RelativeTime } from "@/components/relative-time";
import { REVIEW_LABEL } from "@/lib/pulls";
import type { Review } from "@/lib/types";
import { cn } from "@/lib/utils";

const BORDER = { APPROVED: "border-[color-mix(in_srgb,var(--ok)_55%,var(--bd))]!", CHANGES_REQUESTED: "border-[color-mix(in_srgb,var(--er)_55%,var(--bd))]!", COMMENTED: "" } as const;
const VERB = { APPROVED: "text-[var(--ok)]", CHANGES_REQUESTED: "text-[var(--er)]", COMMENTED: "text-[var(--mu)]" } as const;
const ICON = { APPROVED: Check, CHANGES_REQUESTED: FileDiff, COMMENTED: Eye } as const;

/** A submitted review with a summary: border colour and verb carry the verdict. */
export function ReviewCard({ review, id }: { review: Review; id?: string }) {
  const Icon = ICON[review.state];
  return (
    <TimelineCard id={id} author={review.user.username} className={BORDER[review.state]}>
      <CardHeader
        author={review.user.username}
        right={
          <span className="hidden text-xs sm:inline">
            on <span className="mono text-[var(--ac)]">{review.commit_sha.slice(0, 7)}</span>
          </span>
        }
      >
        <b className={cn("inline-flex items-center gap-1 font-semibold", VERB[review.state])}>
          <Icon size={14} strokeWidth={2.25} aria-hidden />
          {REVIEW_LABEL[review.state]}
        </b>
        <RelativeTime date={review.submitted_at} />
      </CardHeader>
      <div className="px-3 py-3 sm:px-4">
        <Markdown content={review.body} className="prose-md" />
      </div>
    </TimelineCard>
  );
}
