/**
 * Turning a parsed workflow into the jobs a queue can hold: matrix expansion, GitHub's job naming,
 * and the `needs` graph in topological order.
 *
 * A planned job is self-contained — its matrix values are resolved, its labels are strings — so the
 * server can store it and a runner can execute it without re-reading the workflow.
 */
import { type Contexts, type Json, evaluateString, evaluateToken } from "./expr.ts";
import type { JobModel, WorkflowModel } from "./model.ts";

export const MAX_MATRIX_JOBS = 256;
export const MAX_WORKFLOW_JOBS = 1024;

export interface PlannedJob {
  /** The workflow's job id (`test`), shared by every matrix leg. */
  key: string;
  /** Unique within a run: `test` or `test (20, ubuntu-latest)`. */
  id: string;
  /** What a human sees: the job's `name:` if it set one, else `id`. */
  name: string;
  matrix: Record<string, Json>;
  needs: string[];
  /** `runs-on` flattened to labels; a runner takes the job when it has all of them. */
  labels: string[];
  /** The `if:` as written, evaluated when the job is about to start (it may read `needs`). */
  if?: string;
  failFast: boolean;
  maxParallel?: number;
  /** The job this came from; the executor walks its steps. */
  job: JobModel;
}

export interface Plan {
  jobs: PlannedJob[];
  errors: string[];
}

/**
 * Expands `strategy.matrix` the way GitHub does: the cross product of the plain keys, then
 * `exclude` removed, then `include` — which extends an existing combination when every key they
 * share already agrees, and otherwise appends a combination of its own.
 */
export function expandMatrix(matrix: Record<string, Json> | null): Record<string, Json>[] {
  if (!matrix) return [{}];
  const include = Array.isArray(matrix.include) ? (matrix.include as Record<string, Json>[]) : [];
  const exclude = Array.isArray(matrix.exclude) ? (matrix.exclude as Record<string, Json>[]) : [];
  const axes = Object.entries(matrix).filter(([key]) => key !== "include" && key !== "exclude");

  let combos: Record<string, Json>[] = [{}];
  for (const [key, values] of axes) {
    const list = Array.isArray(values) ? values : [values];
    if (combos.length > 0 && list.length > MAX_MATRIX_JOBS / combos.length) {
      throw new Error(`matrix exceeds ${MAX_MATRIX_JOBS} combinations`);
    }
    combos = combos.flatMap((combo) => list.map((value) => ({ ...combo, [key]: value })));
  }

  const matchesSubset = (combo: Record<string, Json>, subset: Record<string, Json>) =>
    Object.entries(subset).every(([key, value]) => key in combo && JSON.stringify(combo[key]) === JSON.stringify(value));

  combos = combos.filter((combo) => !exclude.some((ex) => matchesSubset(combo, ex)));

  const axisKeys = new Set(axes.map(([key]) => key));
  for (const extra of include) {
    // An include may only extend a combination through keys the matrix does not already define.
    const overlap = Object.fromEntries(Object.entries(extra).filter(([key]) => axisKeys.has(key)));
    const additions = Object.entries(extra).filter(([key]) => !axisKeys.has(key));
    let attached = false;
    for (const combo of combos) {
      if (!matchesSubset(combo, overlap)) continue;
      for (const [key, value] of additions) combo[key] = value;
      attached = true;
    }
    if (!attached) {
      if (combos.length >= MAX_MATRIX_JOBS) throw new Error(`matrix exceeds ${MAX_MATRIX_JOBS} combinations`);
      combos.push({ ...extra });
    }
  }
  if (combos.length === 0) combos.push({});
  return combos;
}

/** `test (20, ubuntu-latest)` — matrix values in declaration order, as GitHub labels a matrix leg. */
function matrixSuffix(matrix: Record<string, Json>): string {
  const values = Object.values(matrix).map((v) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)));
  return values.length === 0 ? "" : ` (${values.join(", ")})`;
}

function labelsFrom(value: Json): string[] {
  if (value === null) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(labelsFrom);
  if (typeof value === "object") {
    // `runs-on: { group: …, labels: [...] }`
    const record = value as Record<string, Json>;
    return [...labelsFrom(record.group ?? null), ...labelsFrom(record.labels ?? null)];
  }
  return [String(value)];
}

/**
 * Plans every job in a workflow. `contexts` are the ones available before a job runs — `github`,
 * `vars`, `inputs`, `needs` — since `strategy` and `runs-on` may read them.
 */
export function planWorkflow(model: WorkflowModel, contexts: Contexts): Plan {
  const errors: string[] = [];
  const jobs: PlannedJob[] = [];

  for (const job of model.jobs) {
    let strategy: Record<string, Json> | null = null;
    try {
      strategy = (evaluateToken(job.strategy, { contexts }) as Record<string, Json> | null) ?? null;
    } catch (err) {
      errors.push(`job "${job.id}": ${(err as Error).message}`);
      continue;
    }
    const matrixValue = strategy?.matrix ?? null;
    const matrix = matrixValue && typeof matrixValue === "object" && !Array.isArray(matrixValue) ? (matrixValue as Record<string, Json>) : null;
    const failFast = strategy?.["fail-fast"] !== false;
    const maxParallel = typeof strategy?.["max-parallel"] === "number" ? (strategy["max-parallel"] as number) : undefined;

    let legs: Record<string, Json>[];
    try {
      legs = expandMatrix(matrix);
    } catch (err) {
      errors.push(`job "${job.id}": ${(err as Error).message}`);
      continue;
    }
    if (jobs.length + legs.length > MAX_WORKFLOW_JOBS) {
      return { jobs: [], errors: [...errors, `workflow exceeds ${MAX_WORKFLOW_JOBS} expanded jobs`] };
    }

    for (const leg of legs) {
      const legContexts = {
        ...contexts,
        matrix: Object.keys(leg).length > 0 ? leg : null,
        strategy: { "fail-fast": failFast, "job-index": 0, "job-total": 1, "max-parallel": maxParallel ?? 1 },
      };
      let labels: string[];
      let name: string;
      try {
        labels = labelsFrom(evaluateToken(job.runsOn, { contexts: legContexts }));
        name = job.name ? evaluateString(job.name, { contexts: legContexts }) : `${job.id}${matrixSuffix(leg)}`;
      } catch (err) {
        errors.push(`job "${job.id}": ${(err as Error).message}`);
        continue;
      }
      jobs.push({
        key: job.id,
        id: `${job.id}${matrixSuffix(leg)}`,
        name,
        matrix: leg,
        needs: job.needs,
        labels,
        if: job.if,
        failFast,
        maxParallel,
        job,
      });
    }
  }
  return { jobs: topological(jobs, errors), errors };
}

/**
 * Orders jobs so a job never appears before one it needs. The workflow loader has already rejected
 * cycles, so a job left over after the sweep is a bug, not user input — it is appended rather than
 * dropped so nothing disappears silently.
 */
function topological(jobs: PlannedJob[], errors: string[]): PlannedJob[] {
  const byKey = new Map<string, PlannedJob[]>();
  for (const job of jobs) byKey.set(job.key, [...(byKey.get(job.key) ?? []), job]);
  const done = new Set<string>();
  const out: PlannedJob[] = [];
  let progress = true;
  while (progress && out.length < jobs.length) {
    progress = false;
    for (const [key, legs] of byKey) {
      if (done.has(key)) continue;
      if (!legs.every((leg) => leg.needs.every((need) => done.has(need)))) continue;
      out.push(...legs);
      done.add(key);
      progress = true;
    }
  }
  if (out.length < jobs.length) {
    errors.push("jobs could not be ordered: `needs` forms a cycle");
    out.push(...jobs.filter((job) => !done.has(job.key)));
  }
  return out;
}
