import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { repoKey } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import type { Issue, Milestone } from "@/lib/types";

export const milestonesKey = (owner: string, repo: string) => [...repoKey(owner, repo), "milestones"] as const;

export function useMilestones(owner: string, repo: string, state: "open" | "closed" | "all" = "open") {
  return useQuery({
    queryKey: [...milestonesKey(owner, repo), state],
    queryFn: () => api.get<Milestone[]>(repoPath(owner, repo, "/milestones"), { query: { state, per_page: 100 } }),
  });
}

export function useMilestoneWrites(owner: string, repo: string) {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: milestonesKey(owner, repo) });
  return useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: invalidate,
  });
}

/** Sets or clears the issue's milestone; also refreshes issue queries (the nested milestone and counts). */
export function useSetMilestone(owner: string, repo: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ number, milestone }: { number: number; milestone: number | null }) =>
      api.patch<Issue>(repoPath(owner, repo, `/issues/${number}`), { milestone }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...repoKey(owner, repo), "issues"] }),
  });
}
