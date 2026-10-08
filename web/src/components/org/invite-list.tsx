import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { btnPrimary, btnSmDanger, input } from "@/components/controls";
import { Avatar } from "@/components/avatar";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { api } from "@/lib/api";
import type { Invitation, OrgRole } from "@/lib/types";
import { selectClass } from "./org-header";
import { orgKey } from "./use-org";

/** Pending invitations for an org, for its owners. buhtig sends no mail: the invitee accepts in the app. */
export function InviteList({ org }: { org: string }) {
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const key = [...orgKey(org), "invitations"] as const;
  const base = `/orgs/${encodeURIComponent(org)}/invitations`;

  const invitations = useQuery({ queryKey: key, queryFn: () => api.get<Invitation[]>(base, { query: { per_page: 100 } }) });
  const refresh = () => qc.invalidateQueries({ queryKey: orgKey(org) });

  const invite = useMutation({
    mutationFn: (v: { username: string; role: OrgRole }) => api.post<Invitation>(base, v),
    onSuccess: async () => {
      setUsername("");
      await refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api.delete(`${base}/${encodeURIComponent(id)}`),
    onSuccess: refresh,
  });

  const pending = (invitations.data ?? []).filter((i) => i.status === "pending");

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Invitations</b>
        <span className="ml-auto text-[var(--mu)]">{pending.length} pending</span>
      </BoxHeader>
      <form
        className="flex flex-wrap gap-2 border-b border-[var(--bd)] px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate({ username, role });
        }}
      >
        <input
          className={`${input} max-w-[200px]`}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="Username to invite"
          aria-label="Username to invite"
          required
        />
        <select className={selectClass} value={role} onChange={(e) => setRole(e.target.value as OrgRole)} aria-label="Role">
          <option value="member">member</option>
          <option value="owner">owner</option>
        </select>
        <button type="submit" className={btnPrimary} disabled={invite.isPending || !username.trim()}>
          Invite
        </button>
        {invite.isError && (
          <p role="alert" className="w-full text-[var(--er)]">
            {invite.error.message}
          </p>
        )}
      </form>
      {pending.length === 0 ? (
        <p className="px-4 py-3 text-[var(--mu)]">Nobody is waiting on an invitation.</p>
      ) : (
        pending.map((i) => (
          <div key={i.id} className="flex items-center gap-2 border-b border-[var(--bd)] px-4 py-3 last:border-b-0">
            <Avatar username={i.username ?? i.email ?? "?"} size={24} />
            <span className="font-medium text-[var(--tx)]">{i.username ?? i.email}</span>
            <Pill className="capitalize">{i.role}</Pill>
            <span className="text-xs text-[var(--mu)]">
              invited <RelativeTime date={i.created_at} />
            </span>
            <button type="button" className={`${btnSmDanger} ml-auto`} onClick={() => cancel.mutate(i.id)} disabled={cancel.isPending}>
              Cancel
            </button>
          </div>
        ))
      )}
    </Box>
  );
}
