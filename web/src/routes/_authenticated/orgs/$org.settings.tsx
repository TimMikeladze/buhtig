import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { btnPrimary, input } from "@/components/controls";
import { MemberList } from "@/components/org/member-list";
import { FieldLabel } from "@/components/org/org-header";
import { Denied, OrgScreen } from "@/components/org/org-screen";
import { orgKey, useOrgMembers, useOrgRole } from "@/components/org/use-org";
import { Box, BoxHeader } from "@/components/repo/bits";
import { ApiError, api } from "@/lib/api";
import type { Org } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/orgs/$org/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const { org } = Route.useParams();
  const { user } = Route.useRouteContext();
  return (
    <OrgScreen org={org} me={user.username} active="settings">
      {(o) => <Settings org={o} me={user.username} />}
    </OrgScreen>
  );
}

function Settings({ org, me }: { org: Org; me: string }) {
  const { role, loading } = useOrgRole(org.name, me);
  const members = useOrgMembers(org.name);
  if (loading) return <p className="text-[var(--mu)]">Loading…</p>;
  if (role !== "owner") return <Denied>Only owners of {org.name} can change its settings.</Denied>;
  return (
    <div className="max-w-[760px]">
      <Profile org={org} />
      {members.error instanceof ApiError ? (
        <p className="text-[var(--er)]">{members.error.message}</p>
      ) : (
        members.data && <MemberList org={org.name} members={members.data} me={me} canManage />
      )}
      <DangerZone org={org} />
    </div>
  );
}

function Profile({ org }: { org: Org }) {
  const qc = useQueryClient();
  const [description, setDescription] = useState(org.description);
  const save = useMutation({
    mutationFn: () => api.patch<Org>(`/orgs/${encodeURIComponent(org.name)}`, { description }),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["owner", org.name] }), qc.invalidateQueries({ queryKey: ["orgs"] })]);
    },
  });
  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Profile</b>
      </BoxHeader>
      <form
        className="space-y-2 p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div>
          <FieldLabel htmlFor="org-name">Name</FieldLabel>
          <input id="org-name" className={`${input} opacity-70`} value={org.name} readOnly aria-describedby="org-name-note" />
          <p id="org-name-note" className="mt-0.5 text-[11px] text-[var(--mu)]">
            An org's name is part of every repository URL and can't be changed.
          </p>
        </div>
        <div>
          <FieldLabel htmlFor="org-desc">Description</FieldLabel>
          <input id="org-desc" className={input} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="flex items-center gap-2">
          <button type="submit" className={btnPrimary} disabled={save.isPending || description === org.description}>
            Save
          </button>
          {save.isSuccess && description === org.description && <span className="text-[11px] text-[var(--ok)]">Saved</span>}
          {save.error && <span className="text-[var(--er)]">{save.error.message}</span>}
        </div>
      </form>
    </Box>
  );
}

function DangerZone({ org }: { org: Org }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api.delete(`/orgs/${encodeURIComponent(org.name)}`),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: orgKey(org.name) });
      await qc.invalidateQueries({ queryKey: ["orgs"] });
      await qc.invalidateQueries({ queryKey: ["repos"] });
      void navigate({ to: "/" });
    },
  });
  return (
    <Box className="border-[var(--er)]">
      <BoxHeader>
        <b className="font-semibold text-[var(--er)]">Danger zone</b>
      </BoxHeader>
      <form
        className="space-y-2 p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed === org.name) remove.mutate();
        }}
      >
        <p className="text-[var(--mu)]">Deleting {org.name} removes its teams, memberships and every repository it owns, including the files on disk. This can't be undone.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-[200px]">
            <FieldLabel htmlFor="org-delete">Type {org.name} to confirm</FieldLabel>
            <input id="org-delete" className={input} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
          <button
            type="submit"
            disabled={typed !== org.name || remove.isPending}
            className="inline-flex h-[22px] items-center rounded-[3px] border border-[var(--er)] bg-[var(--pn)] px-2 font-bold text-[var(--er)] hover:bg-[var(--hd)] disabled:pointer-events-none disabled:opacity-50"
          >
            Delete organization
          </button>
        </div>
        {remove.error && <p className="text-[var(--er)]">{remove.error.message}</p>}
      </form>
    </Box>
  );
}
