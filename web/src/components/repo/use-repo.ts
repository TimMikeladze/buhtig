import { useQuery } from "@tanstack/react-query";
import { api, repoPath } from "@/lib/api";
import type { Branch, Commit, Issue, PullRequest, Release, Repo, Tag } from "@/lib/types";

const ALL = { per_page: 100 };

export const repoKey = (owner: string, repo: string) => ["repos", owner, repo] as const;

export function useRepo(owner: string, repo: string) {
  return useQuery({ queryKey: repoKey(owner, repo), queryFn: () => api.get<Repo>(repoPath(owner, repo)) });
}

/** The query object behind `useRepo`, for components that already hold a `Repo` and want to write to it. */
export const useRepoQuery = useRepo;

export function useReleases(owner: string, repo: string) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "releases"],
    queryFn: () => api.get<Release[]>(repoPath(owner, repo, "/releases"), { query: ALL }),
  });
}

export function useBranches(owner: string, repo: string) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "branches"],
    queryFn: () => api.get<Branch[]>(repoPath(owner, repo, "/branches"), { query: ALL }),
  });
}

export function useTags(owner: string, repo: string) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "tags"],
    queryFn: () => api.get<Tag[]>(repoPath(owner, repo, "/tags"), { query: ALL }),
  });
}

/** The newest commit touching `path` on `ref` (one request); null for an empty history. */
export function useLastCommit(owner: string, repo: string, ref: string, path: string, enabled = true) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "last-commit", ref, path],
    queryFn: async () => (await api.get<Commit[]>(repoPath(owner, repo, "/commits"), { query: { sha: ref, path: path || undefined, per_page: 1 } }))[0] ?? null,
    enabled,
  });
}

export function useOpenCounts(owner: string, repo: string) {
  const issues = useQuery({
    queryKey: [...repoKey(owner, repo), "issues", { state: "open", count: true }],
    queryFn: () => api.get<Issue[]>(repoPath(owner, repo, "/issues"), { query: { state: "open", ...ALL } }),
  });
  const pulls = useQuery({
    queryKey: [...repoKey(owner, repo), "pulls", { state: "open", count: true }],
    queryFn: () => api.get<PullRequest[]>(repoPath(owner, repo, "/pulls"), { query: { state: "open", ...ALL } }),
  });
  return { issues: issues.data?.length, pulls: pulls.data?.length };
}
