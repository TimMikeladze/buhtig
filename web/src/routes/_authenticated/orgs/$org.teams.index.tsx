import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btnPrimary, input } from "@/components/controls";
import { FieldLabel, orgHref } from "@/components/org/org-header";
import { Denied, OrgScreen } from "@/components/org/org-screen";
import { orgKey, useOrgRole, useTeams } from "@/components/org/use-org";
import { Box, BoxHeader } from "@/components/repo/bits";
import { ApiError, api } from "@/lib/api";
import type { Team } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/orgs/$org/teams/")({
  component: TeamsPage,
});

function TeamsPage() {
  const { org } = Route.useParams();
  const { user } = Route.useRouteContext();
  return (
    <OrgScreen org={org} me={user.username} active="teams">
      {() => <Teams org={org} me={user.username} />}
    </OrgScreen>
  );
}

function Teams({ org, me }: { org: string; me: string }) {
  const qc = useQueryClient();
  const teams = useTeams(org);
  const { role } = useOrgRole(org, me);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () => api.post<Team>(`/orgs/${encodeURIComponent(org)}/teams`, { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: async () => {
      setName("");
      setDescription("");
      await qc.invalidateQueries({ queryKey: [...orgKey(org), "teams"] });
    },
  });

  if (teams.error instanceof ApiError && teams.error.status === 403) return <Denied>Only members of {org} can see its teams.</Denied>;
  if (teams.error) return <p className="text-[var(--er)]">{teams.error.message}</p>;
  if (!teams.data) return <p className="text-[var(--mu)]">Loading…</p>;

  return (
    <>
      <Box>
        <BoxHeader>
          <b className="font-semibold text-[var(--tx)]">
            {teams.data.length} {teams.data.length === 1 ? "team" : "teams"}
          </b>
        </BoxHeader>
        {teams.data.length === 0 && <p className="px-2.5 py-3 text-[var(--mu)]">No teams yet.</p>}
        {teams.data.map((t) => (
          <AppLink key={t.id} href={orgHref(org, `/teams/${t.id}`)} className="flex min-h-6 items-center gap-3 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold text-[var(--lk)]">{t.name}</span>
              {t.description && <span className="text-[var(--mu)]"> {t.description}</span>}
            </span>
          </AppLink>
        ))}
      </Box>
      {role === "owner" && (
        <Box>
          <BoxHeader>
            <b className="font-semibold text-[var(--tx)]">New team</b>
          </BoxHeader>
          <form
            className="flex flex-wrap items-end gap-2 p-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) create.mutate();
            }}
          >
            <div className="w-full sm:w-[180px]">
              <FieldLabel htmlFor="team-name">Name</FieldLabel>
              <input id="team-name" className={input} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="developers" />
            </div>
            <div className="min-w-0 flex-1 basis-[200px]">
              <FieldLabel htmlFor="team-desc">Description</FieldLabel>
              <input id="team-desc" className={input} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
            </div>
            <button type="submit" className={btnPrimary} disabled={create.isPending || !name.trim()}>
              Create team
            </button>
            {create.error && <p className="w-full text-[var(--er)]">{create.error.message}</p>}
          </form>
        </Box>
      )}
    </>
  );
}
