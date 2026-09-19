import { useQuery } from "@tanstack/react-query";
import { repoKey } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import type { BranchProtection, Comment, Commit, DiffFile, PullRequest, Review } from "@/lib/types";

const ALL = { per_page: 100 };

/** Lists are fetched one page of this size; the API sends no totals, so a full page means "at least this many". */
export const PAGE_CAP = 100;

/** Every cached pull request query for a repo (lists, details, reviews, counts): invalidate this after a write. */
export const pullsKey = (owner: string, repo: string) => [...repoKey(owner, repo), "pulls"] as const;

export function usePullList(owner: string, repo: string, state: "open" | "closed" | "all") {
  return useQuery({
    queryKey: [...pullsKey(owner, repo), "list", state],
    queryFn: () => api.get<PullRequest[]>(repoPath(owner, repo, "/pulls"), { query: { state, ...ALL } }),
  });
}

export function usePull(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...pullsKey(owner, repo), "detail", number],
    queryFn: () => api.get<PullRequest>(repoPath(owner, repo, `/pulls/${number}`)),
    enabled: number > 0,
    retry: false,
  });
}

export function usePullReviews(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...pullsKey(owner, repo), "detail", number, "reviews"],
    queryFn: () => api.get<Review[]>(repoPath(owner, repo, `/pulls/${number}/reviews`), { query: ALL }),
    enabled: number > 0,
  });
}

export function usePullComments(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...pullsKey(owner, repo), "detail", number, "comments"],
    queryFn: () => api.get<Comment[]>(repoPath(owner, repo, `/pulls/${number}/comments`), { query: ALL }),
    enabled: number > 0,
  });
}

export function usePullCommits(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...pullsKey(owner, repo), "detail", number, "commits"],
    queryFn: () => api.get<Commit[]>(repoPath(owner, repo, `/pulls/${number}/commits`), { query: ALL }),
    enabled: number > 0,
  });
}

export function usePullFiles(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: [...pullsKey(owner, repo), "detail", number, "files"],
    queryFn: () => api.get<DiffFile[]>(repoPath(owner, repo, `/pulls/${number}/files`), { query: ALL }),
    enabled: number > 0,
  });
}

/** Branch protections are admin-only to read; for anyone else `data` stays undefined, which the merge status shows as an unknown approval requirement (the server decides at merge time). */
export function useProtections(owner: string, repo: string, isAdmin: boolean) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "branch-protections"],
    queryFn: () => api.get<BranchProtection[]>(repoPath(owner, repo, "/branch-protections"), { query: ALL }),
    enabled: isAdmin,
    retry: false,
  });
}
