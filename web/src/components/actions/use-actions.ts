import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, repoPath } from "@/lib/api";

/** Shapes of `/repos/:o/:r/actions/*` — the same routes any other client would use. */
export interface WorkflowRun {
  id: number;
  name: string;
  workflow_path: string;
  run_number: number;
  run_attempt: number;
  event: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | "failure" | "cancelled" | "skipped" | "timed_out" | null;
  head_branch: string | null;
  head_sha: string;
  actor: { username: string } | null;
  repository: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface WorkflowJobStep {
  id: string;
  name: string;
  conclusion?: string;
  outcome?: string;
}

export interface WorkflowJob {
  id: number;
  run_id: number;
  name: string;
  job_key: string;
  matrix: Record<string, unknown>;
  needs: string[];
  labels: string[];
  status: "queued" | "in_progress" | "completed";
  conclusion: WorkflowRun["conclusion"];
  runner_name: string | null;
  attempts: number;
  steps: WorkflowJobStep[];
  outputs: Record<string, string>;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
}

/** One `workflow_dispatch` input, as the workflow declares it. */
export interface InputSpec {
  type: "string" | "number" | "boolean" | "choice" | "environment";
  required: boolean;
  description?: string;
  default?: string;
  options?: string[];
}

export interface WorkflowSummary {
  id: string;
  name: string;
  path: string;
  state: "active" | "invalid";
  errors: { message: string; line?: number; col?: number }[];
  /** The "Run workflow" form: null when the workflow has no `workflow_dispatch`. */
  dispatch: Record<string, InputSpec> | null;
  last_run: WorkflowRun | null;
}

export interface LogLine {
  seq: number;
  stream: string;
  line: string;
  at: string;
}

export const actionsKey = (owner: string, repo: string) => ["repos", owner, repo, "actions"] as const;

/** A run that has not finished is re-read on a timer, so a page left open follows it. */
const livePolling = (isLive: boolean) => (isLive ? 2_000 : false);

export function useWorkflows(owner: string, repo: string) {
  return useQuery({
    queryKey: [...actionsKey(owner, repo), "workflows"],
    queryFn: () => api.get<{ workflows: WorkflowSummary[] }>(repoPath(owner, repo, "/actions/workflows")),
  });
}

export function useRuns(owner: string, repo: string, filter: { workflow?: string; branch?: string; status?: string } = {}) {
  return useQuery({
    queryKey: [...actionsKey(owner, repo), "runs", filter],
    queryFn: () =>
      api.get<{ total_count: number; workflow_runs: WorkflowRun[] }>(repoPath(owner, repo, "/actions/runs"), {
        query: { per_page: 50, ...filter },
      }),
    refetchInterval: 5_000,
  });
}

export function useRun(owner: string, repo: string, runId: number) {
  return useQuery({
    queryKey: [...actionsKey(owner, repo), "run", runId],
    queryFn: () => api.get<WorkflowRun>(repoPath(owner, repo, `/actions/runs/${runId}`)),
    refetchInterval: (query) => livePolling(query.state.data?.status !== "completed"),
  });
}

export function useRunJobs(owner: string, repo: string, runId: number) {
  return useQuery({
    queryKey: [...actionsKey(owner, repo), "run", runId, "jobs"],
    queryFn: () => api.get<{ jobs: WorkflowJob[] }>(repoPath(owner, repo, `/actions/runs/${runId}/jobs`)),
    refetchInterval: (query) => livePolling(!!query.state.data?.jobs.some((job) => job.status !== "completed")),
  });
}

/**
 * A job's log, kept as the lines seen so far and extended with whatever is new. Asking only for
 * what comes after the last sequence number is what keeps a long, running job cheap to watch.
 */
export function useJobLog(owner: string, repo: string, jobId: number | null, live: boolean) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const cursor = useRef(-1);

  useEffect(() => {
    setLines([]);
    cursor.current = -1;
  }, [jobId]);

  useEffect(() => {
    if (jobId === null) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const body = await api.get<{ lines: LogLine[]; next: number }>(repoPath(owner, repo, `/actions/jobs/${jobId}/logs`), {
          query: { format: "json", after: cursor.current },
        });
        if (cancelled || body.lines.length === 0) return;
        cursor.current = body.next;
        setLines((previous) => [...previous, ...body.lines]);
      } catch {
        // A log that cannot be read right now is not worth interrupting the page for.
      }
    };
    void tick();
    if (!live) return () => {
      cancelled = true;
    };
    const timer = setInterval(tick, 1_500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [owner, repo, jobId, live]);

  return lines;
}

/** Starts a run by hand. The server validates the inputs again and is the one that decides. */
export function useDispatch(owner: string, repo: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { workflow: string; ref: string; inputs: Record<string, string | number | boolean> }) =>
      api.post<WorkflowRun>(repoPath(owner, repo, `/actions/workflows/${encodeURIComponent(input.workflow)}/dispatches`), {
        ref: input.ref,
        inputs: input.inputs,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: actionsKey(owner, repo) }),
  });
}

export function useRunActions(owner: string, repo: string, runId: number) {
  const client = useQueryClient();
  const invalidate = () => client.invalidateQueries({ queryKey: actionsKey(owner, repo) });
  const rerun = useMutation({
    mutationFn: () => api.post<WorkflowRun>(repoPath(owner, repo, `/actions/runs/${runId}/rerun`)),
    onSuccess: invalidate,
  });
  const cancel = useMutation({
    mutationFn: () => api.post<WorkflowRun>(repoPath(owner, repo, `/actions/runs/${runId}/cancel`)),
    onSuccess: invalidate,
  });
  return { rerun, cancel };
}
