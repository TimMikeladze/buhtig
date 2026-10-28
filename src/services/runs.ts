/**
 * The run record: turning an event into rows a queue can hold.
 *
 * A push or a pull request arrives on the event bus, the workflows are read **out of the commit**
 * (no checkout), triggers are matched, the matrix and `needs` DAG are planned, and one
 * `workflow_runs` row plus one `workflow_jobs` row per matrix leg are written as `queued`.
 *
 * The run keeps the workflow's source. That makes a run immutable — editing the file later cannot
 * change what a queued job does — and it means a runner needs no repo access to execute: the
 * acquire payload carries the YAML and the runner re-parses and re-plans it, picking its leg by
 * `job_key` and matrix. Serializing the parser's token tree would not survive JSON; re-parsing does.
 */
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { fetchRepoAtRef, parseUses, readCommitMetadata } from "../actions/actions.ts";
import { matchesTrigger, type TriggerEvent } from "../actions/events.ts";
import { callSpec, dispatchInputs, declaresEvent } from "../actions/model.ts";
import { concurrencyOf, expandWorkflow, resolveInputs, type ExpandedJob, type WorkflowResolver } from "../actions/reusable.ts";
import type { Contexts, Json } from "../actions/expr.ts";
import { loadWorkflowsFromCommit, type LoadedWorkflow } from "../actions/workflows.ts";
import { git, gitOk } from "../git/exec.ts";
import type { AppContext } from "../server.ts";
import { publicUrlOf } from "../config.ts";
import { ServiceError } from "./errors.ts";
import { events, type DomainEvent } from "./events.ts";
import { basename, join } from "node:path";
import { repoDir, type Repo } from "./repos.ts";
import { listVariables } from "./secrets.ts";

export type RunStatusValue = "queued" | "in_progress" | "completed";
export type ConclusionValue = "success" | "failure" | "cancelled" | "skipped" | "timed_out";

export interface RunRow {
  id: number;
  repo_id: number;
  workflow_path: string;
  workflow_name: string;
  workflow_content: string;
  event: string;
  event_action: string | null;
  event_payload: string;
  ref: string;
  head_branch: string | null;
  sha: string;
  actor_id: string | null;
  run_number: number;
  run_attempt: number;
  status: RunStatusValue;
  conclusion: ConclusionValue | null;
  secrets_allowed: number;
  concurrency_group: string | null;
  cancel_in_progress: number;
  inputs_json: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface JobRow {
  id: number;
  run_id: number;
  job_key: string;
  leg_id: string;
  name: string;
  matrix_json: string;
  needs_json: string;
  labels_json: string;
  if_expr: string | null;
  status: RunStatusValue;
  conclusion: ConclusionValue | null;
  runner_id: number | null;
  runner_name: string | null;
  token_hash: string | null;
  lease_expires_at: string | null;
  attempts: number;
  steps_json: string;
  outputs_json: string;
  error: string | null;
  /** Set when this row came out of a reusable workflow: the calling job's key. */
  parent_key: string | null;
  /** The workflow this job's steps live in; null means the run's own. */
  workflow_content: string | null;
  workflow_path: string | null;
  /** The job and leg to run inside that workflow (differs from `job_key` for a called job). */
  exec_job_key: string | null;
  exec_leg_id: string | null;
  inputs_json: string;
  /** null: every repo secret. `"inherit"`: the caller's set. A map: called name → caller name. */
  secrets_json: string | null;
  call_outputs_json: string | null;
  concurrency_group: string | null;
  cancel_in_progress: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

/** What `recordRun` needs to know about the thing that happened. */
export interface RunTrigger {
  repo: Repo;
  /** `push`, `pull_request`, `workflow_dispatch`, `schedule`. */
  event: string;
  /** Activity type for `types:` filters (`opened`, `synchronize`, …). */
  action?: string;
  ref: string;
  /** Source and target branches for a pull request whose run ref is `refs/pull/<n>/head`. */
  headRef?: string;
  baseRef?: string;
  sha: string;
  actorId: string | null;
  /** The webhook-shaped payload, handed to the job as `github.event`. */
  payload?: Record<string, unknown>;
  /** Paths the event touched, for `paths` / `paths-ignore`. Computed from git when absent. */
  paths?: string[];
  /** Previous sha of the ref, used to compute changed paths. */
  before?: string | null;
  /** False for a fork pull request: no secrets, read-only token. */
  secretsAllowed?: boolean;
  /** `workflow_dispatch` inputs. */
  inputs?: Record<string, Json>;
  /** `workflow_dispatch`: the one workflow this run is for, since no trigger filter selects it. */
  workflowPath?: string;
}

export interface RecordedRun {
  run: RunRow;
  jobs: JobRow[];
}

interface PullRunIdentity {
  head_repo_id: number | null;
  head_ref: string;
  base_ref: string;
  head_sha: string;
}

function pullNumber(payload: Record<string, Json>, pull: Record<string, Json> | undefined): number | null {
  const number = payload.number ?? pull?.number;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function storedPull(db: Database, repoId: number, number: number): PullRunIdentity | null {
  return db.query<PullRunIdentity, [number, number]>(
    `SELECT p.head_repo_id, p.head_ref, p.base_ref, p.head_sha FROM pulls p
     JOIN issues i ON i.id = p.issue_id WHERE i.repo_id = ? AND i.number = ?`,
  ).get(repoId, number);
}

/** Old PR rows may name the base branch and allow secrets; every credential consumer reads through here. */
function safePullRun(db: Database, run: RunRow | null): RunRow | null {
  if (!run || run.event !== "pull_request") return run;
  let payload: Record<string, Json> = {};
  try {
    const value: unknown = JSON.parse(run.event_payload);
    if (value && typeof value === "object" && !Array.isArray(value)) payload = value as Record<string, Json>;
  } catch {}
  const pull = payload.pull_request as Record<string, Json> | undefined;
  const head = pull?.head as Record<string, Json> | undefined;
  const number = pullNumber(payload, pull);
  const stored = number === null ? null : storedPull(db, run.repo_id, number);
  const sameRepo = stored && (stored.head_repo_id === null || stored.head_repo_id === run.repo_id);
  return {
    ...run,
    ref: `refs/pull/${number ?? `run-${run.id}`}/head`,
    head_branch: typeof head?.ref === "string" ? head.ref : stored?.head_ref ?? run.head_branch,
    // The event snapshot also has to identify a same-repo head: losing a fork relation cannot grant trust.
    secrets_allowed: run.secrets_allowed === 1 && sameRepo && head?.repo === null ? 1 : 0,
  };
}

const MAX_CHANGED_PATHS = 3000;

/** Paths a push changed, for `paths:` filters. Best effort: an unknown range means "everything". */
async function changedPaths(dir: string, before: string | null | undefined, sha: string): Promise<string[] | undefined> {
  const range = before && !/^0+$/.test(before) ? `${before}..${sha}` : null;
  const args = range ? ["diff", "--name-only", "-z", range] : ["show", "--name-only", "--pretty=format:", "-z", sha];
  const res = await git(args, { cwd: dir });
  if (res.code !== 0) return undefined;
  const paths = res.stdout.split("\0").filter(Boolean);
  return paths.length > MAX_CHANGED_PATHS ? undefined : paths;
}

/** The `github` context as it is at planning time; the runner gets the full one when it acquires the job. */
function planningContexts(ctx: AppContext, trigger: RunTrigger, vars: Record<string, string>): Contexts {
  const branch = trigger.ref.startsWith("refs/heads/") ? trigger.ref.slice("refs/heads/".length) : null;
  return {
    github: {
      event_name: trigger.event,
      event: (trigger.payload ?? {}) as Json,
      ref: trigger.ref,
      ref_name: trigger.ref.replace(/^refs\/(heads|tags|pull)\//, ""),
      ref_type: trigger.ref.startsWith("refs/tags/") ? "tag" : "branch",
      head_ref: trigger.headRef ?? branch,
      base_ref: trigger.baseRef ?? branch,
      sha: trigger.sha,
      repository: `${trigger.repo.owner}/${trigger.repo.name}`,
      repository_owner: trigger.repo.owner,
      actor: "",
      workflow: "",
      server_url: publicUrlOf(ctx),
      api_url: `${publicUrlOf(ctx)}/api/v1`,
    },
    vars,
    secrets: {},
    needs: {},
    inputs: (trigger.inputs ?? {}) as Json,
    env: {},
    job: {},
    runner: {},
    steps: {},
  };
}

/** The `TriggerEvent` the `on:` matcher decides against. */
function triggerEvent(trigger: RunTrigger, paths: string[] | undefined): TriggerEvent {
  return {
    name: trigger.event,
    ref: trigger.event === "pull_request" && trigger.baseRef
      ? `refs/heads/${trigger.baseRef}`
      : trigger.ref.startsWith("refs/heads/") ? trigger.ref : undefined,
    tagRef: trigger.ref.startsWith("refs/tags/") ? trigger.ref : undefined,
    paths,
    action: trigger.action,
  };
}

function nextRunNumber(db: Database, repoId: number, path: string): number {
  const row = db
    .query<{ n: number }, [number, string]>("SELECT COALESCE(MAX(run_number), 0) + 1 AS n FROM workflow_runs WHERE repo_id = ? AND workflow_path = ?")
    .get(repoId, path);
  return row?.n ?? 1;
}

/**
 * Records every run the event triggers. Errors in one workflow stop that workflow only; a workflow
 * that fails to plan is recorded as a completed, failed run so the failure is visible rather than
 * silent.
 */
export async function recordRun(ctx: AppContext, trigger: RunTrigger): Promise<RecordedRun[]> {
  const dir = repoDir(ctx.dataDir, trigger.repo);
  const workflows = await loadWorkflowsFromCommit(dir, trigger.sha);
  if (workflows.length === 0) return [];
  const paths = trigger.paths ?? (trigger.event === "push" ? await changedPaths(dir, trigger.before, trigger.sha) : undefined);
  const event = triggerEvent(trigger, paths);
  const vars = listVariables(ctx.db, trigger.repo);
  const contexts = planningContexts(ctx, trigger, vars);
  const resolve = workflowResolver(ctx, dir, trigger.sha);

  const out: RecordedRun[] = [];
  for (const workflow of workflows) {
    // A workflow that does not parse cannot say what triggers it, so it is recorded as a failed run
    // on whatever event arrived — the way GitHub surfaces an invalid workflow file.
    if (!workflow.template || !workflow.model) {
      out.push(writeRun(ctx, trigger, workflow, { jobs: [], errors: [workflow.errors.map(diagnostic).join("; ")] }, contexts));
      continue;
    }
    if (trigger.event === "workflow_dispatch" ? workflow.path !== trigger.workflowPath : !matchesTrigger(workflow.template, event)) continue;
    const expansion = await expandWorkflow({ content: workflow.content, path: workflow.path, model: workflow.model, contexts }, resolve);
    out.push(writeRun(ctx, trigger, workflow, expansion, contexts));
  }
  return out;
}

/**
 * Finds the workflow a `uses:` names. A local path is read out of the run's own commit, so a call
 * always means the version of the file that was pushed; a `owner/repo/path@ref` is fetched into the
 * same immutable, SHA-keyed cache actions use.
 */
function workflowResolver(ctx: AppContext, gitDir: string, sha: string): WorkflowResolver {
  return async (uses: string) => {
    if (uses.startsWith("./")) {
      const path = uses.slice(2);
      const content = await readCommitMetadata(gitDir, sha, path);
      return { path, content };
    }
    const parsed = parseUses(uses);
    if (!parsed?.subdir) {
      throw new Error(`unsupported \`uses: ${uses}\`: expected ./path/to/workflow.yml or owner/repo/path/to/workflow.yml@ref`);
    }
    const { owner, repo, ref, subdir: path } = parsed;
    const dir = await fetchRepoAtRef(owner, repo, ref, {
      workspace: gitDir,
      cacheDir: join(ctx.dataDir, "actions-cache"),
      registry: Bun.env.BUHTIG_ACTIONS_REGISTRY,
      allow: Bun.env.BUHTIG_ACTIONS_ALLOW?.split(",").map((s) => s.trim()).filter(Boolean),
    });
    return { path: `${owner}/${repo}/${path}@${ref}`, content: await readCommitMetadata(dir, basename(dir), path) };
  };
}

function diagnostic(error: { message: string; line?: number; col?: number }): string {
  return error.line ? `line ${error.line}, col ${error.col}: ${error.message}` : error.message;
}

/** Writes one run and its jobs in a single transaction, so a half-planned run is never observable. */
function writeRun(ctx: AppContext, trigger: RunTrigger, workflow: LoadedWorkflow, expansion: { jobs: ExpandedJob[]; errors: string[] }, contexts: Contexts): RecordedRun {
  const db = ctx.db;
  const branch = trigger.headRef ?? (trigger.ref.startsWith("refs/heads/") ? trigger.ref.slice("refs/heads/".length) : null);
  const failed = expansion.errors.length > 0 || expansion.jobs.length === 0;
  const concurrency = workflow.model ? concurrencyOf(workflow.model.concurrency, contexts) : undefined;

  const recorded = db.transaction(() => {
    const run = db
      .query<RunRow, SQLQueryBindings[]>(
        `INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, event_action, event_payload,
           ref, head_branch, sha, actor_id, run_number, status, conclusion, secrets_allowed, concurrency_group, cancel_in_progress, inputs_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        trigger.repo.id,
        workflow.path,
        workflow.name,
        workflow.content,
        trigger.event,
        trigger.action ?? null,
        JSON.stringify(trigger.payload ?? {}),
        trigger.ref,
        branch,
        trigger.sha,
        trigger.actorId,
        nextRunNumber(db, trigger.repo.id, workflow.path),
        failed ? "completed" : "queued",
        failed ? "failure" : null,
        trigger.secretsAllowed === false ? 0 : 1,
        concurrency?.group ?? null,
        concurrency?.cancelInProgress ? 1 : 0,
        JSON.stringify(trigger.inputs ?? {}),
      ) as RunRow;

    if (failed) {
      const message = expansion.errors.filter(Boolean).join("; ") || "the workflow planned no jobs";
      db.query("UPDATE workflow_runs SET completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(run.id);
      const job = db
        .query<JobRow, SQLQueryBindings[]>(
          `INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, status, conclusion, error, completed_at)
           VALUES (?, ?, ?, ?, 'completed', 'failure', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING *`,
        )
        .get(run.id, "__plan", "__plan", "Plan workflow", message) as JobRow;
      return { run: getRun(db, run.id) as RunRow, jobs: [job] };
    }

    const insert = db.query<JobRow, SQLQueryBindings[]>(
      `INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, matrix_json, needs_json, labels_json, if_expr,
         parent_key, workflow_content, workflow_path, exec_job_key, exec_leg_id, inputs_json, secrets_json, call_outputs_json,
         concurrency_group, cancel_in_progress)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    );
    const jobs = expansion.jobs.map(
      (job) =>
        insert.get(
          run.id,
          job.key,
          job.legId,
          job.name,
          JSON.stringify(job.matrix),
          JSON.stringify(job.needs),
          JSON.stringify(job.labels),
          job.if ?? null,
          job.parentKey ?? null,
          job.workflowContent ?? null,
          job.workflowPath ?? null,
          job.execJobKey,
          job.execLegId,
          JSON.stringify(job.inputs),
          job.secrets === null ? null : JSON.stringify(job.secrets),
          job.callOutputs && Object.keys(job.callOutputs).length > 0 ? JSON.stringify(job.callOutputs) : null,
          job.concurrency?.group ?? null,
          job.concurrency?.cancelInProgress ? 1 : 0,
        ) as JobRow,
    );
    return { run, jobs };
  })();

  if (!failed) applyRunConcurrency(db, recorded.run);
  return recorded;
}

/**
 * GitHub's concurrency rule, at the run level: one run of a group runs, one waits, and a third
 * replaces the waiting one. `cancel-in-progress` additionally stops whatever is already running.
 * The waiting run simply stays `queued` — `acquireJob` will not hand out its jobs while an older
 * run of the group is still going.
 */
export function applyRunConcurrency(db: Database, run: RunRow): void {
  if (!run.concurrency_group) return;
  const others = db
    .query<RunRow, [number, string, number]>(
      "SELECT * FROM workflow_runs WHERE repo_id = ? AND concurrency_group = ? AND id <> ? AND status <> 'completed' ORDER BY id",
    )
    .all(run.repo_id, run.concurrency_group, run.id);
  for (const other of others) {
    const pending = other.status === "queued" && other.started_at === null;
    if (run.cancel_in_progress || pending) {
      cancelRun(db, other.id);
      db.query("UPDATE workflow_jobs SET error = COALESCE(error, ?) WHERE run_id = ? AND conclusion = 'cancelled'").run(
        `superseded by run #${run.run_number} in concurrency group ${run.concurrency_group}`,
        other.id,
      );
    }
  }
}

/** True when an older run of the same group is still going, so this one has to wait its turn. */
export function blockedByConcurrency(db: Database, run: RunRow): boolean {
  if (!run.concurrency_group) return false;
  const older = db
    .query<{ n: number }, [number, string, number]>(
      "SELECT COUNT(*) AS n FROM workflow_runs WHERE repo_id = ? AND concurrency_group = ? AND id < ? AND status <> 'completed'",
    )
    .get(run.repo_id, run.concurrency_group, run.id);
  return (older?.n ?? 0) > 0;
}

export interface DispatchInput {
  /** Workflow file path, or just its file name. */
  workflow: string;
  /** Branch or tag: `main`, `refs/heads/main`, `refs/tags/v1`. */
  ref: string;
  inputs?: Record<string, Json>;
  actorId: string | null;
}

/**
 * Starts a run by hand — `workflow_dispatch`. The ref is resolved to the commit it points at, the
 * workflow is read from *that* commit, and the inputs are checked against what it declares, so the
 * run records what will actually happen rather than what the caller hoped.
 */
export async function dispatchRun(ctx: AppContext, repo: Repo, input: DispatchInput): Promise<RunRow> {
  const dir = repoDir(ctx.dataDir, repo);
  const ref = input.ref.startsWith("refs/") ? input.ref : `refs/heads/${input.ref}`;
  const sha = (await git(["rev-parse", "--verify", `${ref}^{commit}`], { cwd: dir })).stdout.trim();
  if (!sha) throw new ServiceError("not_found", `${input.ref} is not a branch or tag in this repository`);

  const workflows = await loadWorkflowsFromCommit(dir, sha);
  const workflow = workflows.find((w) => w.path === input.workflow || w.path.endsWith(`/${input.workflow}`) || w.name === input.workflow);
  if (!workflow) throw new ServiceError("not_found", `${input.workflow} is not a workflow at ${input.ref}`);
  if (!workflow.model) throw new ServiceError("invalid", `${workflow.path} is not valid: ${workflow.errors.map(diagnostic).join("; ")}`);
  const declared = dispatchInputs(workflow.model);
  if (!declared) throw new ServiceError("invalid", `${workflow.path} does not declare \`on: workflow_dispatch\``);

  const errors: string[] = [];
  const inputs = resolveInputs(declared, input.inputs ?? {}, errors);
  if (errors.length > 0) throw new ServiceError("invalid", errors.join("; "));

  const recorded = await recordRun(ctx, {
    repo,
    event: "workflow_dispatch",
    workflowPath: workflow.path,
    ref,
    sha,
    actorId: input.actorId,
    inputs,
    payload: { inputs, ref, workflow: workflow.path },
  });
  const run = recorded[0]?.run;
  if (!run) throw new ServiceError("invalid", `${workflow.path} produced no run`);
  return run;
}

export function getRun(db: Database, id: number): RunRow | null {
  return safePullRun(db, db.query<RunRow, [number]>("SELECT * FROM workflow_runs WHERE id = ?").get(id));
}

export function getRunForRepo(db: Database, repoId: number, id: number): RunRow | null {
  return safePullRun(db, db.query<RunRow, [number, number]>("SELECT * FROM workflow_runs WHERE id = ? AND repo_id = ?").get(id, repoId));
}

export interface RunFilter {
  workflowPath?: string;
  branch?: string;
  event?: string;
  status?: string;
}

export function listRuns(db: Database, repoId: number, filter: RunFilter = {}, limit = 30, offset = 0): RunRow[] {
  const where: string[] = ["repo_id = ?"];
  const args: SQLQueryBindings[] = [repoId];
  if (filter.workflowPath) {
    where.push("workflow_path = ?");
    args.push(filter.workflowPath);
  }
  if (filter.branch) {
    where.push("head_branch = ?");
    args.push(filter.branch);
  }
  if (filter.event) {
    where.push("event = ?");
    args.push(filter.event);
  }
  if (filter.status) {
    where.push(filter.status === "completed" || filter.status === "queued" || filter.status === "in_progress" ? "status = ?" : "conclusion = ?");
    args.push(filter.status);
  }
  return db
    .query<RunRow, SQLQueryBindings[]>(`SELECT * FROM workflow_runs WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset);
}

export function countRuns(db: Database, repoId: number): number {
  return db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM workflow_runs WHERE repo_id = ?").get(repoId)!.n;
}

export function listJobs(db: Database, runId: number): JobRow[] {
  return db.query<JobRow, [number]>("SELECT * FROM workflow_jobs WHERE run_id = ? ORDER BY id").all(runId);
}

export function getJob(db: Database, id: number): JobRow | null {
  return db.query<JobRow, [number]>("SELECT * FROM workflow_jobs WHERE id = ?").get(id);
}

/** The job's run and repo id, for routes that reach a job by id and still have to check access. */
export function jobRepoId(db: Database, jobId: number): number | null {
  const row = db
    .query<{ repo_id: number }, [number]>("SELECT r.repo_id FROM workflow_jobs j JOIN workflow_runs r ON r.id = j.run_id WHERE j.id = ?")
    .get(jobId);
  return row?.repo_id ?? null;
}

/** Per-job log cap: a runaway step fills its job's log and stops, rather than the disk. */
export const MAX_LOG_LINES = 50_000;
export const MAX_LOG_LINE = 8 * 1024;

export function appendLogs(db: Database, jobId: number, lines: { line: string; stream?: string }[]): number {
  if (lines.length === 0) return 0;
  const next = db.query<{ n: number }, [number]>("SELECT COALESCE(MAX(seq), -1) + 1 AS n FROM workflow_logs WHERE job_id = ?").get(jobId)!.n;
  const insert = db.query("INSERT OR IGNORE INTO workflow_logs (job_id, seq, stream, line) VALUES (?, ?, ?, ?)");
  let seq = next;
  db.transaction(() => {
    for (const entry of lines) {
      if (seq >= MAX_LOG_LINES) break;
      insert.run(jobId, seq++, entry.stream === "stderr" ? "stderr" : "stdout", entry.line.slice(0, MAX_LOG_LINE));
    }
  })();
  return seq;
}

export interface LogLine {
  seq: number;
  stream: string;
  line: string;
  at: string;
}

export function readLogs(db: Database, jobId: number, after = -1, limit = 2000): LogLine[] {
  return db
    .query<LogLine, [number, number, number]>("SELECT seq, stream, line, at FROM workflow_logs WHERE job_id = ? AND seq > ? ORDER BY seq LIMIT ?")
    .all(jobId, after, limit);
}

/** Rolls the run's own status up from its jobs: in progress while any is, then the worst conclusion. */
export function refreshRunStatus(db: Database, runId: number): void {
  const jobs = listJobs(db, runId);
  if (jobs.length === 0) return;
  const anyRunning = jobs.some((j) => j.status === "in_progress");
  const allDone = jobs.every((j) => j.status === "completed");
  if (!allDone) {
    db.query("UPDATE workflow_runs SET status = ?, started_at = COALESCE(started_at, CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END) WHERE id = ?").run(
      anyRunning ? "in_progress" : "queued",
      anyRunning ? 1 : 0,
      runId,
    );
    return;
  }
  const conclusions = jobs.map((j) => j.conclusion);
  const conclusion: ConclusionValue = conclusions.includes("failure")
    ? "failure"
    : conclusions.includes("timed_out")
      ? "timed_out"
      : conclusions.includes("cancelled")
        ? "cancelled"
        : conclusions.every((c) => c === "skipped")
          ? "skipped"
          : "success";
  db.query(
    `UPDATE workflow_runs SET status = 'completed', conclusion = ?, started_at = COALESCE(started_at, created_at),
       completed_at = COALESCE(completed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ?`,
  ).run(conclusion, runId);
}

/** Cancels a run: queued jobs become `cancelled`, running ones are told to stop at their next heartbeat. */
export function cancelRun(db: Database, runId: number): void {
  db.transaction(() => {
    db.query(
      `UPDATE workflow_jobs SET status = 'completed', conclusion = 'cancelled', token_hash = NULL, completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE run_id = ? AND status = 'queued'`,
    ).run(runId);
    // A leased job is left in_progress with a zero lease: the runner sees `cancelled` on its next heartbeat.
    db.query("UPDATE workflow_jobs SET lease_expires_at = '1970-01-01T00:00:00.000Z' WHERE run_id = ? AND status = 'in_progress'").run(runId);
  })();
  refreshRunStatus(db, runId);
}

/** Re-runs the recorded execution snapshot as a fresh attempt, retaining inputs, secret mappings and concurrency. */
export function rerun(db: Database, run: RunRow): RunRow {
  run = safePullRun(db, run)!;
  const jobs = listJobs(db, run.id);
  return db.transaction(() => {
    const fresh = db
      .query<RunRow, SQLQueryBindings[]>(
        `INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, event_action, event_payload,
           ref, head_branch, sha, actor_id, run_number, run_attempt, secrets_allowed, inputs_json, concurrency_group, cancel_in_progress)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        run.repo_id,
        run.workflow_path,
        run.workflow_name,
        run.workflow_content,
        run.event,
        run.event_action,
        run.event_payload,
        run.ref,
        run.head_branch,
        run.sha,
        run.actor_id,
        run.run_number,
        run.run_attempt + 1,
        run.secrets_allowed,
        run.inputs_json,
        run.concurrency_group,
        run.cancel_in_progress,
      ) as RunRow;
    if (jobs.every((job) => job.job_key === "__plan")) {
      const error = jobs[0]?.error ?? "The recorded workflow has no executable jobs";
      db.query(
        `INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, status, conclusion, error, completed_at)
         VALUES (?, '__plan', '__plan', 'Plan workflow', 'completed', 'failure', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      ).run(fresh.id, error);
      db.query(
        `UPDATE workflow_runs SET status = 'completed', conclusion = 'failure', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
      ).run(fresh.id);
      return getRun(db, fresh.id) as RunRow;
    }
    const insert = db.query(
      `INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, matrix_json, needs_json, labels_json, if_expr,
         parent_key, workflow_content, workflow_path, exec_job_key, exec_leg_id, inputs_json, secrets_json, call_outputs_json,
         concurrency_group, cancel_in_progress)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const job of jobs) {
      if (job.job_key === "__plan") continue;
      insert.run(
        fresh.id, job.job_key, job.leg_id, job.name, job.matrix_json, job.needs_json, job.labels_json, job.if_expr,
        job.parent_key, job.workflow_content, job.workflow_path, job.exec_job_key, job.exec_leg_id, job.inputs_json,
        job.secrets_json, job.call_outputs_json, job.concurrency_group, job.cancel_in_progress,
      );
    }
    applyRunConcurrency(db, fresh);
    return fresh;
  })();
}

/**
 * Subscribes the run recorder to the event bus, exactly where the webhook dispatcher listens.
 * A failure here is logged and never touches the push that caused it.
 */
export class RunRecorder {
  private unsubscribe?: () => void;
  private pending = new Set<Promise<void>>();

  constructor(private ctx: AppContext) {}

  start(): void {
    this.unsubscribe ??= events.subscribe((event) => {
      const task = this.onEvent(event);
      this.pending.add(task);
      const settled = () => { this.pending.delete(task); };
      void task.then(settled, settled);
      return task;
    });
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await Promise.allSettled(this.pending);
  }

  private async onEvent(event: DomainEvent): Promise<void> {
    const trigger = this.triggerFor(event);
    if (!trigger) return;
    try {
      await recordRun(this.ctx, trigger);
    } catch (err) {
      console.error(`recording a workflow run for ${event.repo.owner}/${event.repo.name} failed:`, err);
    }
  }

  private triggerFor(event: DomainEvent): RunTrigger | null {
    const payload = event.payload as Record<string, Json>;
    if (event.type === "push") {
      const after = payload.after;
      if (typeof after !== "string" || /^0+$/.test(after)) return null; // a deletion runs nothing
      return {
        repo: event.repo,
        event: "push",
        ref: String(payload.ref ?? ""),
        sha: after,
        before: typeof payload.before === "string" ? payload.before : null,
        actorId: event.sender.id,
        payload: event.payload,
      };
    }
    if (event.type === "pull_request") {
      const pr = payload.pull_request as Record<string, Json> | undefined;
      const action = String(payload.action ?? event.action);
      // GitHub's default `types:` for pull_request; anything else needs the workflow to ask for it.
      if (!pr || !["opened", "reopened", "synchronize", "closed", "edited", "ready_for_review"].includes(action)) return null;
      const number = pullNumber(payload, pr);
      if (number === null) return null;
      const stored = storedPull(this.ctx.db, event.repo.id, number);
      if (!stored) return null;
      return {
        repo: event.repo,
        event: "pull_request",
        action,
        ref: `refs/pull/${number}/head`,
        headRef: stored.head_ref,
        baseRef: stored.base_ref,
        sha: stored.head_sha,
        actorId: event.sender.id,
        payload: event.payload,
        secretsAllowed: stored.head_repo_id === null || stored.head_repo_id === event.repo.id,
      };
    }
    return null;
  }
}
