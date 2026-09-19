import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import type { Org, OrgMember, OrgRole, PublicUser, Repo, Team, TeamMember, TeamRepoGrant } from "@/lib/types";

const ALL = { per_page: 100 };

export const orgKey = (org: string) => ["orgs", org] as const;
export const teamKey = (id: number | string) => ["teams", String(id)] as const;

const enc = encodeURIComponent;

export function useOrg(name: string) {
  return useQuery({ queryKey: orgKey(name), queryFn: () => api.get<Org>(`/orgs/${enc(name)}`) });
}

/** Orgs the signed-in user belongs to (the same query, and cache entry, as the dashboard's). */
export function useMyOrgs() {
  return useQuery({ queryKey: ["orgs"], queryFn: () => api.get<Org[]>("/orgs") });
}

export type Owner = { kind: "org"; org: Org } | { kind: "user"; user: PublicUser };

/**
 * What `/:owner` names. Your own orgs and existing users resolve without a failed request;
 * an org you're not in is the last lookup, and a name that's neither is a 404.
 */
export function useOwner(name: string) {
  const mine = useMyOrgs();
  return useQuery({
    queryKey: ["owner", name],
    enabled: mine.isSuccess,
    queryFn: async (): Promise<Owner> => {
      const own = mine.data?.find((o) => o.name.toLowerCase() === name.toLowerCase());
      if (own) return { kind: "org", org: own };
      try {
        return { kind: "user", user: await api.get<PublicUser>(`/users/${enc(name)}`) };
      } catch (e) {
        if (!(e instanceof ApiError && e.isNotFound)) throw e;
      }
      return { kind: "org", org: await api.get<Org>(`/orgs/${enc(name)}`) };
    },
  });
}

/** Members are visible to members only: a 403 means the caller isn't one. */
export function useOrgMembers(org: string) {
  return useQuery({
    queryKey: [...orgKey(org), "members"],
    queryFn: () => api.get<OrgMember[]>(`/orgs/${enc(org)}/members`, { query: ALL }),
    retry: false,
  });
}

/** The caller's standing in the org. `role` is null while loading or for outsiders. */
export function useOrgRole(org: string, username: string | undefined): { role: OrgRole | null; loading: boolean } {
  const members = useOrgMembers(org);
  const role = members.data?.find((m) => m.username === username)?.role ?? null;
  return { role, loading: members.isPending };
}

export function useOrgRepos(org: string) {
  return useQuery({ queryKey: [...orgKey(org), "repos"], queryFn: () => api.get<Repo[]>(`/orgs/${enc(org)}/repos`, { query: ALL }) });
}

export function useUserRepos(name: string) {
  return useQuery({ queryKey: ["users", name, "repos"], queryFn: () => api.get<Repo[]>(`/users/${enc(name)}/repos`, { query: ALL }) });
}

export function useTeams(org: string) {
  return useQuery({ queryKey: [...orgKey(org), "teams"], queryFn: () => api.get<Team[]>(`/orgs/${enc(org)}/teams`, { query: ALL }), retry: false });
}

export function useTeam(id: string) {
  return useQuery({ queryKey: teamKey(id), queryFn: () => api.get<Team>(`/teams/${enc(id)}`), retry: false });
}

export function useTeamMembers(id: string) {
  return useQuery({ queryKey: [...teamKey(id), "members"], queryFn: () => api.get<TeamMember[]>(`/teams/${enc(id)}/members`, { query: ALL }) });
}

export function useTeamRepos(id: string) {
  return useQuery({ queryKey: [...teamKey(id), "repos"], queryFn: () => api.get<TeamRepoGrant[]>(`/teams/${enc(id)}/repos`, { query: ALL }) });
}
