import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AppLink, ownerPath } from "@/components/app-link";
import { btnPrimary, input } from "@/components/controls";
import { Author, Box, BoxHeader } from "@/components/repo/bits";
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
          <div key={m.user_id} className="flex min-h-[26px] flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
            <AppLink href={ownerPath(m.username)} className="min-w-0 flex-1 basis-[120px] truncate text-[var(--lk)]">
              <Author name={m.username} className="text-[var(--lk)]" />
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
            <RelativeTime date={m.created_at} className="hidden w-[90px] text-right text-[11px] text-[var(--mu)] sm:block" />
            {(canManage || self) && !lastOwner ? (
              confirming === m.username ? (
                <span className="flex items-center gap-2 text-[11px]">
                  <button type="button" className="text-[var(--er)] hover:underline" disabled={remove.isPending} onClick={() => remove.mutate(m.username)}>
                    confirm {self ? "leave" : "remove"}
                  </button>
                  <button type="button" className="text-[var(--mu)] hover:text-[var(--tx)]" onClick={() => setConfirming(null)}>
                    cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="text-[11px] text-[var(--mu)] hover:text-[var(--er)]"
                  onClick={() => {
                    remove.reset();
                    setConfirming(m.username);
                  }}
                >
                  {self ? "leave" : "remove"}
                </button>
              )
            ) : (
              <span className="text-[11px] text-[var(--mu)]">{lastOwner ? "last owner" : ""}</span>
            )}
          </div>
        );
      })}
      {error && <p className="border-t border-[var(--bd)] px-2.5 py-1.5 text-[var(--er)]">{error}</p>}
      {canManage && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] p-2.5"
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
