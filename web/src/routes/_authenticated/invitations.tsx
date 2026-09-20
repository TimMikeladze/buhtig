import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/page-header";
import { btn, btnPrimary } from "@/components/controls";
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
      <div className="mx-auto max-w-3xl p-3.5 text-xs">
        {invitations.isError ? (
          <p className="text-[var(--er)]">Failed to load invitations</p>
        ) : rows.length === 0 ? (
          <EmptyState title="No invitations" description="When an org owner invites you, it shows up here." />
        ) : (
          <Box>
            <BoxHeader>Pending</BoxHeader>
            {rows.map((invite) => (
              <div key={invite.id} className="flex items-center gap-2 border-b border-[var(--bd)] px-2.5 py-2 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="text-[var(--tx)]">
                    <span className="font-semibold">{invite.org}</span> as {invite.role}
                  </div>
                  <div className="text-[var(--mu)]">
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
                  Accept
                </button>
                <button type="button" className={btn} onClick={() => answer.mutate({ id: invite.id, action: "reject" })} disabled={answer.isPending}>
                  Decline
                </button>
              </div>
            ))}
          </Box>
        )}
      </div>
    </>
  );
}
