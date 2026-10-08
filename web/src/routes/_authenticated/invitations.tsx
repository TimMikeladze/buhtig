import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/page-header";
import { btn, btnPrimary } from "@/components/controls";
import { Check, Mail } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { EmptyState } from "@/components/empty-state";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { api } from "@/lib/api";
import type { Invitation } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/invitations")({
  component: InvitationsPage,
});

export const INVITATIONS_KEY = ["invitations"] as const;

/** Org invitations waiting for you. buhtig sends no mail, so this page is the inbox. */
function InvitationsPage() {
  const qc = useQueryClient();
  const invitations = useQuery({
    queryKey: INVITATIONS_KEY,
    queryFn: () => api.get<Invitation[]>("/user/invitations"),
  });

  const answer = useMutation({
    mutationFn: (v: { id: string; action: "accept" | "reject" }) => api.post<Invitation>(`/user/invitations/${v.id}/${v.action}`, {}),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: INVITATIONS_KEY });
      await qc.invalidateQueries({ queryKey: ["orgs"] });
    },
  });

  const rows = invitations.data ?? [];

  return (
    <>
      <PageHeader title="Invitations" description="Organizations that have invited you" />
      <div className="mx-auto w-full max-w-[1280px] px-4 py-6 md:px-6"><div className="max-w-3xl">
        {invitations.isError ? (
          <p className="text-[var(--er)]">Failed to load invitations</p>
        ) : rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--bd2)]">
            <EmptyState icon={Mail} title="No invitations" description="When an organization owner invites you, it shows up here." />
          </div>
        ) : (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">Pending</b>
              <span className="rounded-full bg-[var(--hv)] px-1.5 text-[11px] font-medium leading-[18px]">{rows.length}</span>
            </BoxHeader>
            {rows.map((invite) => (
              <div key={invite.id} className="flex flex-wrap items-center gap-3 border-b border-[var(--bd)] px-4 py-3 last:border-b-0">
                <Avatar username={invite.org} size={36} square />
                <div className="min-w-0 flex-1">
                  <div className="text-[var(--tx)]">
                    Join <span className="font-semibold">{invite.org}</span> as <span className="font-medium">{invite.role}</span>
                  </div>
                  <div className="text-xs text-[var(--mu)]">
                    {invite.inviter ? `invited by ${invite.inviter} · ` : ""}
                    <RelativeTime date={invite.created_at} />
                  </div>
                </div>
                <button
                  type="button"
                  className={btnPrimary}
                  onClick={() => answer.mutate({ id: invite.id, action: "accept" })}
                  disabled={answer.isPending}
                >
                  <Check /> Accept
                </button>
                <button type="button" className={btn} onClick={() => answer.mutate({ id: invite.id, action: "reject" })} disabled={answer.isPending}>
                  Decline
                </button>
              </div>
            ))}
          </Box>
        )}
      </div>
      </div>
    </>
  );
}
