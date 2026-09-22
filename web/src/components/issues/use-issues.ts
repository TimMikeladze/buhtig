import { useQuery } from "@tanstack/react-query";
import { repoKey } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { assignableUsers } from "@/lib/issues";
import type { IssueState } from "@/lib/issues";
import type { Collaborator, Comment, Issue, Label, OrgMember, Repo, UserRef } from "@/lib/types";

const ALL = { per_page: 100 };

/** Every cached issue query for a repo (lists, counts, details): invalidate this after a write. */
export const issuesKey = (owner: string, repo: string) => [...repoKey(owner, repo), "issues"] as const;

export function useLabels(owner: string, repo: string) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "labels"],
    queryFn: () => api.get<Label[]>(repoPath(owner, repo, "/labels"), { query: ALL }),
  });
}

export function useIssueList(owner: string, repo: string, state: IssueState | "all", labels: string[], assignee: string | undefined, milestone?: string) {
  return useQuery({
    queryKey: [...issuesKey(owner, repo), "list", { state, labels, assignee, milestone }],
    queryFn: () =>
      api.get<Issue[]>(repoPath(owner, repo, "/issues"), {
        query: { state, labels: labels.join(",") || undefined, assignee, milestone, per_page: 100 },
      }),
  });
}

export function useIssue(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...issuesKey(owner, repo), "detail", number],
    queryFn: () => api.get<Issue>(repoPath(owner, repo, `/issues/${number}`)),
  });
}

export function useComments(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...issuesKey(owner, repo), "detail", number, "comments"],
    queryFn: () => api.get<Comment[]>(repoPath(owner, repo, `/issues/${number}/comments`), { query: ALL }),
  });
}

/**
 * People an issue or PR can be assigned to. The API has no "assignable" listing, so this is the repo's
 * collaborators (writers only), the owner's org members, the owner, and whoever is already assigned.
 */
export function useAssignable(repo: Repo, me: UserRef, current: UserRef[]) {
  const writer = repo.permission === "write" || repo.permission === "admin";
  const collaborators = useQuery({
    queryKey: [...repoKey(repo.owner, repo.name), "collaborators"],
    queryFn: () => api.get<Collaborator[]>(repoPath(repo.owner, repo.name, "/collaborators"), { query: ALL }),
    enabled: writer,
    retry: false,
  });
  const members = useQuery({
    queryKey: ["orgs", repo.owner, "members"],
    queryFn: () => api.get<OrgMember[]>(`/orgs/${encodeURIComponent(repo.owner)}/members`, { query: ALL }),
    enabled: writer && repo.owner_type === "org",
    retry: false,
  });
  const ref = (u: { user_id: string; username: string }): UserRef => ({ id: u.user_id, username: u.username });
  return assignableUsers(
    current,
    [me],
    // The owner is assignable even before we know their id; the list is keyed by username.
    repo.owner_type === "user" ? [{ id: "", username: repo.owner }] : undefined,
    collaborators.data?.map(ref),
    members.data?.map(ref),
  );
}
