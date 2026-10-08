import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink, ownerPath } from "@/components/app-link";
import { btnPrimary, input } from "@/components/controls";
import { FieldLabel, selectClass } from "@/components/org/org-header";
import { teamKey, useTeams } from "@/components/org/use-org";
import { UsersRound } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { repoKey, useRepo } from "@/components/repo/use-repo";
import { ErrorLine, SettingsSectionCard } from "@/components/settings/settings-layout";
import { api, repoPath } from "@/lib/api";
import type { Collaborator, Grant, Repo, Team, TeamRepoGrant } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/settings/access")({
  component: AccessPage,
});

const GRANTS: Grant[] = ["read", "write", "admin"];
const enc = encodeURIComponent;

function AccessPage() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  if (!repo) return null;
  return (
    <>
      <Collaborators repo={repo} />
      {repo.owner_type === "org" && <Teams repo={repo} />}
    </>
  );
}

function PermissionSelect({ label, value, disabled, onChange }: { label: string; value: Grant; disabled?: boolean; onChange: (g: Grant) => void }) {
  return (
    <select aria-label={label} className={selectClass} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Grant)}>
      {GRANTS.map((p) => (
        <option key={p} value={p}>
          {p}
        </option>
      ))}
    </select>
  );
}

function Collaborators({ repo }: { repo: Repo }) {
  const qc = useQueryClient();
  const key = [...repoKey(repo.owner, repo.name), "collaborators"];
  const list = useQuery({ queryKey: key, queryFn: () => api.get<Collaborator[]>(repoPath(repo.owner, repo.name, "/collaborators"), { query: { per_page: 100 } }) });
  const [username, setUsername] = useState("");
  const [permission, setPermission] = useState<Grant>("read");
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const set = useMutation({
    mutationFn: (v: { username: string; permission: Grant }) => api.put<Collaborator>(repoPath(repo.owner, repo.name, `/collaborators/${enc(v.username)}`), { permission: v.permission }),
    onSuccess: async () => {
      setUsername("");
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (u: string) => api.delete(repoPath(repo.owner, repo.name, `/collaborators/${enc(u)}`)),
    onSuccess: refresh,
  });
  const rows = list.data ?? [];

  return (
    <SettingsSectionCard
      title="Collaborators"
      description={
        <>
          People with direct access. The owner <AppLink href={ownerPath(repo.owner)} className="text-[var(--lk)] hover:underline">{repo.owner}</AppLink> always has admin.
        </>
      }
    >
      {list.error ? (
        <ErrorLine error={list.error} />
      ) : !list.data ? (
        <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-4 text-[var(--mu)]">No collaborators yet.</p>
      ) : (
        rows.map((c) => (
          <div key={c.user_id} className="flex min-h-11 items-center gap-3 border-b border-[var(--bd)] px-4 py-2 last:border-b-0 ">
            <AppLink href={ownerPath(c.username)} className="min-w-0 flex-1 truncate">
              <span className="inline-flex items-center gap-2.5">
                <Avatar username={c.username} size={24} />
                <span className="font-medium text-[var(--tx)]">{c.username}</span>
              </span>
            </AppLink>
            <PermissionSelect label={`Permission for ${c.username}`} value={c.permission} disabled={set.isPending} onChange={(p) => set.mutate({ username: c.username, permission: p })} />
            <button type="button" className="rounded-md px-2 py-1 text-xs text-[var(--mu)] transition-colors hover:bg-[color-mix(in_srgb,var(--er)_10%,transparent)] hover:text-[var(--er)]" disabled={remove.isPending} onClick={() => remove.mutate(c.username)}>
              remove
            </button>
          </div>
        ))
      )}
      <ErrorLine error={remove.error} className="border-t border-[var(--bd)]" />
      <form
        className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (username.trim()) set.mutate({ username: username.trim(), permission });
        }}
      >
        <div className="min-w-0 flex-1 basis-[160px]">
          <FieldLabel htmlFor="collab-user">Add collaborator</FieldLabel>
          <input id="collab-user" className={input} placeholder="username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div>
          <FieldLabel htmlFor="collab-perm">Permission</FieldLabel>
          <select id="collab-perm" className={selectClass} value={permission} onChange={(e) => setPermission(e.target.value as Grant)}>
            {GRANTS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className={btnPrimary} disabled={set.isPending || !username.trim()}>
          Add
        </button>
        <ErrorLine error={set.error} className="w-full px-0" />
      </form>
    </SettingsSectionCard>
  );
}

/** Team grants on an org repo. Teams are listed through the org, so a non-member repo admin sees a note instead. */
function Teams({ repo }: { repo: Repo }) {
  const qc = useQueryClient();
  const teams = useTeams(repo.owner);
  const grants = useQueries({
    queries: (teams.data ?? []).map((t) => ({
      queryKey: [...teamKey(t.id), "repos"],
      queryFn: () => api.get<TeamRepoGrant[]>(`/teams/${t.id}/repos`, { query: { per_page: 100 } }),
    })),
  });
  const [teamId, setTeamId] = useState("");
  const [permission, setPermission] = useState<Grant>("read");

  const granted = new Map<string, Grant>();
  (teams.data ?? []).forEach((t, i) => {
    const g = grants[i]?.data?.find((x) => x.repo_id === repo.id);
    if (g) granted.set(t.id, g.permission);
  });
  const withAccess = (teams.data ?? []).filter((t) => granted.has(t.id));
  const available = (teams.data ?? []).filter((t) => !granted.has(t.id));
  const chosen = teamId || String(available[0]?.id ?? "");

  const refresh = (id: string) => qc.invalidateQueries({ queryKey: [...teamKey(id), "repos"] });
  const grant = useMutation({
    mutationFn: (v: { team: Team; permission: Grant }) => api.put<TeamRepoGrant>(`/teams/${v.team.id}/repos/${enc(repo.owner)}/${enc(repo.name)}`, { permission: v.permission }),
    onSuccess: async (_r, v) => {
      setTeamId("");
      await refresh(v.team.id);
    },
  });
  const revoke = useMutation({
    mutationFn: (t: Team) => api.delete(`/teams/${t.id}/repos/${enc(repo.owner)}/${enc(repo.name)}`),
    onSuccess: (_r, t) => refresh(t.id),
  });

  return (
    <SettingsSectionCard title="Teams" description={`Teams in ${repo.owner} with access to this repository.`}>
      {teams.error ? (
        <p className="px-4 py-4 text-[var(--mu)]">Teams are visible to members of {repo.owner}.</p>
      ) : !teams.data ? (
        <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
      ) : withAccess.length === 0 ? (
        <p className="px-4 py-4 text-[var(--mu)]">No teams have access to this repository.</p>
      ) : (
        withAccess.map((t) => (
          <div key={t.id} className="flex min-h-11 items-center gap-3 border-b border-[var(--bd)] px-4 py-2 last:border-b-0 ">
            <AppLink href={`/orgs/${enc(repo.owner)}/teams/${t.id}`} className="flex min-w-0 flex-1 items-center gap-2.5 truncate font-medium text-[var(--tx)] hover:text-[var(--lk)]">
              <span className="inline-flex size-6 items-center justify-center rounded-md bg-[var(--hv)] text-[var(--mu)]">
                <UsersRound size={14} />
              </span>
              {t.name}
            </AppLink>
            <PermissionSelect label={`Permission for ${t.name}`} value={granted.get(t.id) ?? "read"} disabled={grant.isPending} onChange={(p) => grant.mutate({ team: t, permission: p })} />
            <button type="button" className="rounded-md px-2 py-1 text-xs text-[var(--mu)] transition-colors hover:bg-[color-mix(in_srgb,var(--er)_10%,transparent)] hover:text-[var(--er)]" disabled={revoke.isPending} onClick={() => revoke.mutate(t)}>
              remove
            </button>
          </div>
        ))
      )}
      <ErrorLine error={revoke.error} className="border-t border-[var(--bd)]" />
      {teams.data && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-[var(--bd)] bg-[var(--hd)] px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            const team = available.find((t) => String(t.id) === chosen);
            if (team) grant.mutate({ team, permission });
          }}
        >
          <div className="min-w-0 flex-1 basis-[160px]">
            <FieldLabel htmlFor="team-add">Add team</FieldLabel>
            <select id="team-add" className={`${selectClass} w-full`} value={chosen} disabled={available.length === 0} onChange={(e) => setTeamId(e.target.value)}>
              {available.length === 0 && <option value="">No more teams</option>}
              {available.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="team-add-perm">Permission</FieldLabel>
            <select id="team-add-perm" className={selectClass} value={permission} onChange={(e) => setPermission(e.target.value as Grant)}>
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
          <ErrorLine error={grant.error} className="w-full px-0" />
        </form>
      )}
    </SettingsSectionCard>
  );
}
