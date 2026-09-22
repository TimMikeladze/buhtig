import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, repoPath } from "@/lib/api";
import type { Project, ProjectDetail, ProjectItem, ProjectFieldType } from "@/lib/types";

export const projectKey = (id: number) => ["projects", id] as const;

export function useProject(id: number) {
  return useQuery({ queryKey: projectKey(id), queryFn: () => api.get<ProjectDetail>(`/projects/${id}`) });
}

export function useOrgProjects(org: string) {
  return useQuery({ queryKey: ["orgs", org, "projects"], queryFn: () => api.get<Project[]>(`/orgs/${encodeURIComponent(org)}/projects`, { query: { per_page: 100 } }) });
}

export function useRepoProjects(owner: string, repo: string) {
  return useQuery({ queryKey: [...["repos", owner, repo], "projects"], queryFn: () => api.get<Project[]>(repoPath(owner, repo, "/projects"), { query: { per_page: 100 } }) });
}

export function useUserProjects() {
  return useQuery({ queryKey: ["user", "projects"], queryFn: () => api.get<Project[]>("/user/projects", { query: { per_page: 100 } }) });
}

/** Any write on a project just refetches the whole detail: boards are small. */
export function useProjectWrites(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: projectKey(id) });
      void qc.invalidateQueries({ queryKey: ["orgs"] });
      void qc.invalidateQueries({ queryKey: ["repos"] });
      void qc.invalidateQueries({ queryKey: ["user", "projects"] });
    },
  });
}

/** `acme/widgets#12`, `#12` (same repo), or null when it isn't an issue reference. */
export function parseIssueRef(input: string, sameRepo?: string): { owner: string; repo: string; number: number } | null {
  const match = /^(?:(?<owner>[\w.-]+)\/(?<repo>[\w.-]+))?#(?<number>\d+)$/.exec(input.trim().replace(/\s+/g, ""));
  if (!match) return null;
  const owner = match.groups?.owner ?? sameRepo?.split("/")[0];
  const repo = match.groups?.repo ?? sameRepo?.split("/")[1];
  if (!owner || !repo) return null;
  return { owner, repo, number: Number(match.groups?.number) };
}

export const FIELD_TYPES: { value: ProjectFieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "single_select", label: "Single select" },
  { value: "iteration", label: "Iteration" },
];

/** Sets one field on one item (the kanban move). */
export function setFieldValue(id: number, item: number, field: number, value: Record<string, unknown> | null) {
  return api.put<ProjectItem>(`/projects/${id}/items/${item}/fields/${field}`, value);
}
