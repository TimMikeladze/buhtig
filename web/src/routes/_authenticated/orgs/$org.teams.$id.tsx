import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { BookMarked, ChevronLeft, UsersRound } from "lucide-react";
import { useState } from "react";
import { AppLink, ownerPath, repoHref } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btn, btnPrimary, btnSm, btnSmDanger, input } from "@/components/controls";
import { NotFound } from "@/components/not-found";
import { FieldLabel, orgHref, selectClass } from "@/components/org/org-header";
import { OrgScreen } from "@/components/org/org-screen";
import { orgKey, teamKey, useOrgRepos, useOrgRole, useTeam, useTeamMembers, useTeamRepos } from "@/components/org/use-org";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { ApiError, api } from "@/lib/api";
import type { Grant, Org, Team, TeamMember, TeamRepoGrant } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/orgs/$org/teams/$id")({
  component: TeamPage,
});

function TeamPage() {
  const { org, id } = Route.useParams();
  const { user } = Route.useRouteContext();
  return (
    <OrgScreen org={org} me={user.username} active="teams">
      {(o) => <TeamBody org={o} id={id} me={user.username} />}
    </OrgScreen>
  );
}

const enc = encodeURIComponent;

function TeamBody({ org, id, me }: { org: Org; id: string; me: string }) {
  const team = useTeam(id);
  const { role } = useOrgRole(org.name, me);
  if (team.error instanceof ApiError && (team.error.isNotFound || team.error.status === 403)) return <NotFound />;
  if (team.error) return <p className="text-[var(--er)]">{team.error.message}</p>;
  if (!team.data) return <p className="text-[var(--mu)]">Loading…</p>;
  if (team.data.org_id !== org.id) return <NotFound />;
  const canEdit = role === "owner";
  return (
    <>
      <div className="mb-3">
        <AppLink href={orgHref(org.name, "/teams")} className="inline-flex items-center gap-1 text-[13px] text-[var(--mu)] hover:text-[var(--tx)]">
          <ChevronLeft size={14} /> Teams
        </AppLink>
      </div>
      <TeamProfile org={org.name} team={team.data} canEdit={canEdit} />
      <Members id={id} canEdit={canEdit} />
      <Repos org={org.name} id={id} canEdit={canEdit} />
    </>
  );
}

function TeamProfile({ org, team, canEdit }: { org: string; team: Team; canEdit: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(team.name);
  const [description, setDescription] = useState(team.description);
  const save = useMutation({
    mutationFn: () => api.patch<Team>(`/teams/${team.id}`, { name: name.trim(), description }),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: teamKey(team.id) }), qc.invalidateQueries({ queryKey: [...orgKey(org), "teams"] })]);
      setEditing(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/teams/${team.id}`),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: teamKey(team.id) });
      await qc.invalidateQueries({ queryKey: [...orgKey(org), "teams"] });
      void navigate({ to: orgHref(org, "/teams") });
    },
  });

  return (
    <Box>
      <BoxHeader>
        <span className="inline-flex size-6 items-center justify-center rounded-md bg-[var(--hv)] text-[var(--mu)]">
          <UsersRound size={14} />
        </span>
        <b className="text-[14px] font-semibold text-[var(--tx)]">{team.name}</b>
        <Pill>Team</Pill>
        {canEdit && !editing && (
          <span className="ml-auto flex items-center gap-1.5">
            <button type="button" className={btnSm} onClick={() => { save.reset(); setName(team.name); setDescription(team.description); setEditing(true); }}>
              Edit
            </button>
            {confirming ? (
              <>
                <button type="button" className={btnSmDanger} disabled={remove.isPending} onClick={() => remove.mutate()}>
                  Confirm delete
                </button>
                <button type="button" className={btnSm} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className={btnSmDanger} onClick={() => { remove.reset(); setConfirming(true); }}>
                Delete
              </button>
            )}
          </span>
        )}
      </BoxHeader>
      {editing ? (
        <form
          className="flex flex-wrap items-end gap-2 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save.mutate();
          }}
        >
          <div className="w-full sm:w-[180px]">
            <FieldLabel htmlFor="team-edit-name">Name</FieldLabel>
            <input id="team-edit-name" className={input} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="min-w-0 flex-1 basis-[200px]">
            <FieldLabel htmlFor="team-edit-desc">Description</FieldLabel>
            <input id="team-edit-desc" className={input} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <button type="button" className={btn} onClick={() => setEditing(false)}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={save.isPending || !name.trim()}>
            Save
          </button>
          {save.error && <p className="w-full text-[var(--er)]">{save.error.message}</p>}
        </form>
      ) : (
        <p className="px-4 py-3 text-[var(--mu)]">{team.description || "No description."}</p>
      )}
      {remove.error && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--er)]">{remove.error.message}</p>}
    </Box>
  );
}

function Members({ id, canEdit }: { id: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const members = useTeamMembers(id);
  const [username, setUsername] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: [...teamKey(id), "members"] });
  const add = useMutation({
    mutationFn: (name: string) => api.put<TeamMember>(`/teams/${id}/members/${enc(name)}`),
    onSuccess: async () => {
      setUsername("");
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (name: string) => api.delete(`/teams/${id}/members/${enc(name)}`),
    onSuccess: refresh,
  });
  const list = members.data ?? [];

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Members</b>
        {members.data && <Pill>{list.length}</Pill>}
      </BoxHeader>
      {members.error ? (
        <p className="px-4 py-3 text-[var(--er)]">{members.error.message}</p>
      ) : !members.data ? (
        <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
      ) : list.length === 0 ? (
        <p className="px-4 py-4 text-[var(--mu)]">No members yet.</p>
      ) : (
        list.map((m) => (
          <div key={m.user_id} className="flex min-h-11 items-center gap-3 border-b border-[var(--bd)] px-4 py-2 last:border-b-0 ">
            <AppLink href={ownerPath(m.username)} className="group flex min-w-0 flex-1 items-center gap-2.5">
              <Avatar username={m.username} size={28} />
              <span className="truncate font-medium text-[var(--tx)] group-hover:text-[var(--lk)]">{m.username}</span>
            </AppLink>
            <span className="hidden text-xs text-[var(--mu)] sm:block">
              Added <RelativeTime date={m.created_at} />
            </span>
            {canEdit && (
              <button type="button" className="rounded-md px-2 py-1 text-xs text-[var(--mu)] transition-colors hover:bg-[color-mix(in_srgb,var(--er)_10%,transparent)] hover:text-[var(--er)]" disabled={remove.isPending} onClick={() => remove.mutate(m.username)}>
                remove
              </button>
            )}
          </div>
        ))
      )}
      {remove.error && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--er)]">{remove.error.message}</p>}
      {canEdit && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (username.trim()) add.mutate(username.trim());
          }}
        >
          <div className="min-w-0 flex-1 basis-[160px]">
            <FieldLabel htmlFor="team-member">Add member</FieldLabel>
            <input id="team-member" className={input} placeholder="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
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

const GRANTS: Grant[] = ["read", "write", "admin"];

function Repos({ org, id, canEdit }: { org: string; id: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const grants = useTeamRepos(id);
  const orgRepos = useOrgRepos(org);
  const [repo, setRepo] = useState("");
  const [permission, setPermission] = useState<Grant>("read");
  const refresh = () => qc.invalidateQueries({ queryKey: [...teamKey(id), "repos"] });
  const grant = useMutation({
    mutationFn: (v: { repo: string; permission: Grant }) => api.put<TeamRepoGrant>(`/teams/${id}/repos/${enc(org)}/${enc(v.repo)}`, { permission: v.permission }),
    onSuccess: async () => {
      setRepo("");
      await refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (name: string) => api.delete(`/teams/${id}/repos/${enc(org)}/${enc(name)}`),
    onSuccess: refresh,
  });
  const list = grants.data ?? [];
  const available = (orgRepos.data ?? []).filter((r) => !list.some((g) => g.repo_id === r.id));
  const chosen = repo || available[0]?.name || "";

  return (
    <Box>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">Repository access</b>
        {grants.data && <Pill>{list.length}</Pill>}
      </BoxHeader>
      {grants.error ? (
        <p className="px-4 py-3 text-[var(--er)]">{grants.error.message}</p>
      ) : !grants.data ? (
        <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
      ) : list.length === 0 ? (
        <p className="px-4 py-4 text-[var(--mu)]">This team has no repository access yet.</p>
      ) : (
        list.map((g) => (
          <div key={g.repo_id} className="flex min-h-11 items-center gap-3 border-b border-[var(--bd)] px-4 py-2 last:border-b-0 ">
            <AppLink href={repoHref(g.owner, g.name)} className="flex min-w-0 flex-1 items-center gap-2 truncate text-[var(--tx)] hover:text-[var(--lk)]">
              <BookMarked size={15} className="shrink-0 text-[var(--mu)]" />
              <span className="truncate">
                <span className="text-[var(--mu)]">{g.owner}/</span>
                <span className="font-semibold">{g.name}</span>
              </span>
            </AppLink>
            {canEdit ? (
              <>
                <select
                  aria-label={`Permission on ${g.name}`}
                  className={selectClass}
                  value={g.permission}
                  disabled={grant.isPending}
                  onChange={(e) => grant.mutate({ repo: g.name, permission: e.target.value as Grant })}
                >
                  {GRANTS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <button type="button" className="rounded-md px-2 py-1 text-xs text-[var(--mu)] transition-colors hover:bg-[color-mix(in_srgb,var(--er)_10%,transparent)] hover:text-[var(--er)]" disabled={revoke.isPending} onClick={() => revoke.mutate(g.name)}>
                  remove
                </button>
              </>
            ) : (
              <Pill>{g.permission}</Pill>
            )}
          </div>
        ))
      )}
      {(revoke.error ?? grant.error) && <p className="border-t border-[var(--bd)] px-4 py-2 text-[var(--er)]">{(revoke.error ?? grant.error)?.message}</p>}
      {canEdit && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (chosen) grant.mutate({ repo: chosen, permission });
          }}
        >
          <div className="min-w-0 flex-1 basis-[160px]">
            <FieldLabel htmlFor="team-repo">Add repository</FieldLabel>
            <select id="team-repo" className={`${selectClass} w-full`} value={chosen} disabled={available.length === 0} onChange={(e) => setRepo(e.target.value)}>
              {available.length === 0 && <option value="">No more repositories</option>}
              {available.map((r) => (
                <option key={r.id} value={r.name}>
                  {r.full_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="team-repo-perm">Permission</FieldLabel>
            <select id="team-repo-perm" className={selectClass} value={permission} onChange={(e) => setPermission(e.target.value as Grant)}>
              {GRANTS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className={btnPrimary} disabled={grant.isPending || !chosen}>
            Grant
          </button>
        </form>
      )}
    </Box>
  );
}
