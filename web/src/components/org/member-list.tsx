import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AppLink, ownerPath } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btnPrimary, btnSm, btnSmDanger, input } from "@/components/controls";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { api } from "@/lib/api";
import type { OrgMember, OrgRole } from "@/lib/types";
import { FieldLabel, RolePill, selectClass } from "./org-header";
import { orgKey } from "./use-org";

interface MemberListProps {
  org: string;
  members: OrgMember[];
  me: string;
  /** Owners: change roles, remove, and add people. */
  canManage: boolean;
}

/** Org members with roles. Owners edit; anyone may leave. */
export function MemberList({ org, members, me, canManage }: MemberListProps) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const refresh = () => qc.invalidateQueries({ queryKey: orgKey(org) });
  const base = `/orgs/${encodeURIComponent(org)}/members`;

  const setMember = useMutation({
    mutationFn: (v: { username: string; role: OrgRole }) => api.put<OrgMember>(`${base}/${encodeURIComponent(v.username)}`, { role: v.role }),
    onSuccess: refresh,
  });
  const add = useMutation({
    mutationFn: (v: { username: string; role: OrgRole }) => api.put<OrgMember>(`${base}/${encodeURIComponent(v.username)}`, { role: v.role }),
    onSuccess: async () => {
      setUsername("");
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (name: string) => api.delete(`${base}/${encodeURIComponent(name)}`),
    onSuccess: async () => {
      setConfirming(null);
      await refresh();
    },
  });
  const owners = members.filter((m) => m.role === "owner").length;
  const error = setMember.error?.message ?? remove.error?.message;

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">
          {members.length} {members.length === 1 ? "member" : "members"}
        </b>
      </BoxHeader>
      {members.map((m) => {
        const self = m.username === me;
        const lastOwner = m.role === "owner" && owners <= 1;
        return (
          <div key={m.user_id} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0">
            <AppLink href={ownerPath(m.username)} className="group flex min-w-0 flex-1 basis-[160px] items-center gap-3">
              <Avatar username={m.username} size={32} />
              <span className="min-w-0">
                <span className="block truncate font-semibold text-[var(--tx)] group-hover:text-[var(--lk)]">
                  {m.username}
                  {self && <span className="ml-1.5 font-normal text-[var(--mu)]">(you)</span>}
                </span>
                <span className="block text-xs text-[var(--mu)]">
                  Joined <RelativeTime date={m.created_at} />
                </span>
              </span>
            </AppLink>
            {canManage && !lastOwner ? (
              <select
                aria-label={`Role of ${m.username}`}
                className={selectClass}
                value={m.role}
                disabled={setMember.isPending}
                onChange={(e) => setMember.mutate({ username: m.username, role: e.target.value as OrgRole })}
              >
                <option value="member">member</option>
                <option value="owner">owner</option>
              </select>
            ) : (
              <RolePill role={m.role} />
            )}
            {(canManage || self) && !lastOwner ? (
              confirming === m.username ? (
                <span className="flex items-center gap-1.5">
                  <button type="button" className={btnSmDanger} disabled={remove.isPending} onClick={() => remove.mutate(m.username)}>
                    Confirm {self ? "leave" : "remove"}
                  </button>
                  <button type="button" className={btnSm} onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="rounded-md px-2 py-1 text-xs text-[var(--mu)] transition-colors hover:bg-[color-mix(in_srgb,var(--er)_10%,transparent)] hover:text-[var(--er)]"
                  onClick={() => {
                    remove.reset();
                    setConfirming(m.username);
                  }}
                >
                  {self ? "leave" : "remove"}
                </button>
              )
            ) : (
              <span className="text-xs text-[var(--mu)]">{lastOwner ? "Last owner" : ""}</span>
            )}
          </div>
        );
      })}
      {error && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--er)]">{error}</p>}
      {canManage && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (username.trim()) add.mutate({ username: username.trim(), role });
          }}
        >
          <div className="min-w-0 flex-1 basis-[160px]">
            <FieldLabel htmlFor="member-username">Add member</FieldLabel>
            <input id="member-username" className={input} placeholder="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
          </div>
          <div>
            <FieldLabel htmlFor="member-role">Role</FieldLabel>
            <select id="member-role" className={selectClass} value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              <option value="member">member</option>
              <option value="owner">owner</option>
            </select>
          </div>
          <button type="submit" className={btnPrimary} disabled={add.isPending || !username.trim()}>
            Add
          </button>
          {add.error && <p className="w-full text-[var(--er)]">{add.error.message}</p>}
        </form>
      )}
    </Box>
  );
}
