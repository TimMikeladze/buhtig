/**
 * The queue, from the server's side: registering runners, handing out jobs under a lease, and
 * taking back the ones whose lease ran out.
 *
 * The server holds every piece of state. A runner holds none: it acquires a job, streams logs and
 * reports a conclusion, and if it dies mid-step the lease expires and the job goes back to
 * `queued`. That is the whole scaling story — capacity is the same binary run again.
 *
 * Dispatch decisions (`needs` satisfied, `if:` true) are made *here*, at acquire time, not at plan
 * time, because both of them can only be answered once the jobs they depend on have finished.
 */
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { hashToken, safeEqual } from "../auth/compare.ts";
import { evaluateCondition, type Contexts, type Json } from "../actions/expr.ts";
import { ServiceError } from "./errors.ts";
import { getRepoById, type Repo } from "./repos.ts";
import { callOutputs } from "../actions/reusable.ts";
import { blockedByConcurrency, getRun, listJobs, refreshRunStatus, type ConclusionValue, type JobRow, type RunRow } from "./runs.ts";
import { secretsFor, listVariables } from "./secrets.ts";

export const RUNNER_TOKEN_PREFIX = "bhr_";
export const REGISTRATION_TOKEN_PREFIX = "bhrt_";
export const JOB_TOKEN_PREFIX = "bhj_";

/** How long a lease lasts. A runner heartbeats well inside this; a dead one loses its job after it. */
export const LEASE_SECONDS = 60;
/** How long `acquire` holds a request open waiting for work. */
export const ACQUIRE_TIMEOUT_MS = 25_000;
/** A job requeued this many times is failed rather than handed out again. */
export const MAX_JOB_ATTEMPTS = 3;
export const MAX_JOB_TOKEN_AGE_MS = 6 * 60 * 60_000;

export type ScopeType = "instance" | "org" | "repo";

export interface RunnerRow {
  id: number;
  scope_type: ScopeType;
  scope_id: string | null;
  name: string;
  labels_json: string;
  token_hash: string;
  ephemeral: number;
  status: "online" | "offline";
  last_seen_at: string | null;
  created_at: string;
}

export interface RunnerInfo {
  id: number;
  name: string;
  scope: ScopeType;
  labels: string[];
  status: string;
  ephemeral: boolean;
  last_seen_at: string | null;
  created_at: string;
}

export const runnerJson = (row: RunnerRow): RunnerInfo => ({
  id: row.id,
  name: row.name,
  scope: row.scope_type,
  labels: JSON.parse(row.labels_json) as string[],
  status: row.status,
  ephemeral: row.ephemeral === 1,
  last_seen_at: row.last_seen_at,
  created_at: row.created_at,
});

function randomToken(prefix: string): string {
  return prefix + Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
}

function iso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

/** A one-shot registration token. It expires, and it is consumed the moment a runner uses it. */
export function createRegistrationToken(db: Database, scope: { type: ScopeType; id?: string | null }, ttlMs = 60 * 60_000): { token: string; expires_at: string } {
  const token = randomToken(REGISTRATION_TOKEN_PREFIX);
  const expires = iso(ttlMs);
  db.query("INSERT INTO runner_tokens (token_hash, scope_type, scope_id, expires_at) VALUES (?, ?, ?, ?)").run(
    hashToken(token),
    scope.type,
    scope.id ?? null,
    expires,
  );
  return { token, expires_at: expires };
}

export interface RegisterInput {
  name: string;
  labels?: string[];
  ephemeral?: boolean;
}

export const DEFAULT_LABELS = ["self-hosted"];

/** Exchanges a registration token for a runner and its own token. The registration token dies here. */
export function registerRunner(db: Database, registrationToken: string, input: RegisterInput): { runner: RunnerRow; token: string } {
  const hash = hashToken(registrationToken);
  const row = db
    .query<{ token_hash: string; scope_type: ScopeType; scope_id: string | null; expires_at: string; used_at: string | null }, [string]>(
      "SELECT * FROM runner_tokens WHERE token_hash = ?",
    )
    .get(hash);
  if (!row || !safeEqual(row.token_hash, hash)) throw new ServiceError("invalid", "unknown registration token");
  if (row.used_at) throw new ServiceError("invalid", "this registration token has already been used");
  if (Date.parse(row.expires_at) <= Date.now()) throw new ServiceError("invalid", "this registration token has expired");

  const name = input.name.trim() || "runner";
  if (name.length > 100) throw new ServiceError("invalid", "a runner name may be at most 100 characters");
  const labels = [...new Set([...DEFAULT_LABELS, ...(input.labels ?? [])].map((l) => l.trim().toLowerCase()).filter(Boolean))];
  const token = randomToken(RUNNER_TOKEN_PREFIX);
  const runner = db.transaction(() => {
    db.query("UPDATE runner_tokens SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE token_hash = ?").run(hash);
    return db
      .query<RunnerRow, [ScopeType, string | null, string, string, string, number]>(
        `INSERT INTO runners (scope_type, scope_id, name, labels_json, token_hash, ephemeral, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING *`,
      )
      .get(row.scope_type, row.scope_id, name, JSON.stringify(labels), hashToken(token), input.ephemeral ? 1 : 0) as RunnerRow;
  })();
  return { runner, token };
}

export function runnerByToken(db: Database, token: string): RunnerRow | null {
  const hash = hashToken(token);
  const row = db.query<RunnerRow, [string]>("SELECT * FROM runners WHERE token_hash = ?").get(hash);
  return row && safeEqual(row.token_hash, hash) ? row : null;
}

export function listRunners(db: Database, scope: { type: ScopeType; id?: string | null }): RunnerRow[] {
  return db
    .query<RunnerRow, [ScopeType, string | null]>("SELECT * FROM runners WHERE scope_type = ? AND scope_id IS ? ORDER BY id")
    .all(scope.type, scope.id ?? null);
}

export function deleteRunner(db: Database, id: number): void {
  const res = db.query("DELETE FROM runners WHERE id = ?").run(id);
  if (res.changes === 0) throw new ServiceError("not_found", "Runner not found");
}

export function touchRunner(db: Database, id: number): void {
  db.query("UPDATE runners SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), status = 'online' WHERE id = ?").run(id);
}

/** A runner takes a job when it carries every label the job asked for; extra labels are fine. */
export function labelsMatch(jobLabels: string[], runnerLabels: string[]): boolean {
  const have = new Set(runnerLabels.map((l) => l.toLowerCase()));
  return jobLabels.every((label) => have.has(label.toLowerCase()));
}

/**
 * The keys a job can be waited on by: its own, and — when it came out of a reusable workflow — the
 * calling job's, so `needs: [deploy]` waits for every job the call expanded into.
 */
function groupKeys(job: JobRow): string[] {
  return job.parent_key && job.parent_key !== job.job_key ? [job.job_key, job.parent_key] : [job.job_key];
}

/** The `needs` context: what each completed job concluded and what it output. */
export function needsContext(jobs: JobRow[]): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const job of jobs) {
    if (job.status !== "completed") continue;
    for (const key of groupKeys(job)) {
      const existing = out[key] as { result: string; outputs: Record<string, Json> } | undefined;
      const outputs = { ...(existing?.outputs ?? {}), ...(JSON.parse(job.outputs_json) as Record<string, Json>) };
      // A matrix job's `needs` entry is the worst of its legs, as on GitHub.
      const result = existing && existing.result !== "success" ? existing.result : (job.conclusion ?? "skipped");
      out[key] = { result, outputs };
    }
  }
  return out;
}

const STATUS_CALL = /\b(success|failure|cancelled|always)\s*\(/;

interface Eligibility {
  ready: boolean;
  /** Set when the job should be resolved without running: `needs` failed, or its `if:` is false. */
  skip?: boolean;
}

/**
 * Whether a queued job may be handed out now. A job whose `needs` have not finished simply waits; a
 * job whose `needs` failed is skipped unless its `if:` asks about status; a job whose `if:` is false
 * is skipped.
 */
export function eligibility(job: JobRow, siblings: JobRow[], run: RunRow, contexts: Contexts): Eligibility {
  const needs = JSON.parse(job.needs_json) as string[];
  const byKey = new Map<string, JobRow[]>();
  for (const sibling of siblings) {
    for (const key of groupKeys(sibling)) byKey.set(key, [...(byKey.get(key) ?? []), sibling]);
  }

  for (const need of needs) {
    const legs = byKey.get(need) ?? [];
    if (legs.length === 0) return { ready: true, skip: true }; // a `needs` that planned no jobs can never run
    if (!legs.every((leg) => leg.status === "completed")) return { ready: false };
  }
  const failedNeed = needs.some((need) => (byKey.get(need) ?? []).some((leg) => leg.conclusion !== "success" && leg.conclusion !== "skipped"));
  const condition = job.if_expr;
  if (failedNeed && (!condition || !STATUS_CALL.test(condition))) return { ready: true, skip: true };
  if (!condition) return { ready: true };

  const status = failedNeed ? "failure" : "success";
  try {
    const value = evaluateCondition(condition, { contexts: { ...contexts, needs: needsContext(siblings) }, status });
    return value ? { ready: true } : { ready: true, skip: true };
  } catch (err) {
    // An `if:` that cannot be evaluated fails the job rather than blocking the queue on it.
    void err;
    void run;
    return { ready: true, skip: true };
  }
}

export interface JobAssignment {
  job: JobRow;
  run: RunRow;
  repo: Repo;
  /** The per-job token: the artifact and cache API, and `GITHUB_TOKEN`. */
  token: string;
  lease_expires_at: string;
}

/**
 * The secrets this job is allowed to see. An ordinary job sees the repo's; one that came out of a
 * reusable workflow sees only what the caller passed — `inherit` hands on the caller's own set, and
 * a mapping hands on exactly the named ones, renamed.
 */
export function secretsForJob(db: Database, repo: Repo, run: RunRow, job: JobRow): Record<string, string> {
  if (run.secrets_allowed !== 1) return {};
  const available = secretsFor(db, repo);
  if (job.secrets_json === null) return available;
  const spec = JSON.parse(job.secrets_json) as "inherit" | Record<string, string>;
  if (spec === "inherit") return available;
  const out: Record<string, string> = {};
  for (const [name, source] of Object.entries(spec)) {
    const value = available[source];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** The contexts a job needs before it starts, minus `needs`, which is computed from its siblings. */
function baseContexts(db: Database, repo: Repo, run: RunRow, job: JobRow, serverUrl: string): Contexts {
  const event = JSON.parse(run.event_payload) as Record<string, Json>;
  const pull = event.pull_request as Record<string, Json> | undefined;
  const base = pull?.base as Record<string, Json> | undefined;
  return {
    github: {
      event_name: run.event,
      event,
      ref: run.ref,
      ref_name: run.ref.replace(/^refs\/(heads|tags|pull)\//, ""),
      ref_type: run.ref.startsWith("refs/tags/") ? "tag" : "branch",
      head_ref: run.event === "pull_request" ? run.head_branch : null,
      base_ref: run.event === "pull_request" ? (base?.ref ?? pull?.base_ref ?? null) : run.head_branch,
      sha: run.sha,
      repository: `${repo.owner}/${repo.name}`,
      repository_owner: repo.owner,
      workflow: run.workflow_name,
      run_id: String(run.id),
      run_number: String(run.run_number),
      run_attempt: String(run.run_attempt),
      job: job.job_key,
      actor: "",
      server_url: serverUrl,
      api_url: `${serverUrl}/api/v1`,
    },
    vars: listVariables(db, repo),
    secrets: secretsForJob(db, repo, run, job),
    needs: {},
    inputs: JSON.parse(job.inputs_json) as Json,
    env: {},
    matrix: null,
    job: {},
    runner: {},
    steps: {},
    strategy: {},
  };
}

/** Keyset pages preserve FIFO among eligible candidates without a global queue-prefix cutoff. */
function* queuedCandidates(db: Database, runner: RunnerRow): Generator<JobRow> {
  const scope = runner.scope_type === "instance" ? "" : runner.scope_type === "repo" ? "AND r.repo_id = ?" : "AND p.owner_org_id = ?";
  const scopeArgs: SQLQueryBindings[] = runner.scope_type === "instance" ? [] : [runner.scope_id];
  const labels = JSON.stringify((JSON.parse(runner.labels_json) as string[]).map((label) => label.toLowerCase()));
  // Conditions can skip unmatched jobs; non-ASCII labels need JavaScript's Unicode case matching.
  const query = db.query<JobRow, SQLQueryBindings[]>(
    `SELECT j.* FROM workflow_jobs j JOIN workflow_runs r ON r.id = j.run_id JOIN repos p ON p.id = r.repo_id
     WHERE j.status = 'queued' AND r.status <> 'completed' ${scope}
       AND (j.if_expr IS NOT NULL OR json_array_length(j.needs_json) > 0
         OR EXISTS (SELECT 1 FROM json_each(j.labels_json) required WHERE length(CAST(required.value AS BLOB)) <> length(required.value))
         OR NOT EXISTS (SELECT 1 FROM json_each(j.labels_json) required
           WHERE NOT EXISTS (SELECT 1 FROM json_each(?) available WHERE available.value = lower(required.value))))
       AND j.id > ? ORDER BY j.id LIMIT 200`,
  );
  let cursor = 0;
  for (;;) {
    const page = query.all(...scopeArgs, labels, cursor);
    for (const job of page) { cursor = job.id; yield job; }
    if (page.length < 200) return;
  }
}

/**
 * Hands one job to a runner, or answers null. Everything happens in one transaction: the job is
 * claimed with a conditional update, so two runners polling at the same instant cannot both win it.
 */
export function acquireJob(db: Database, runner: RunnerRow, leaseMs = LEASE_SECONDS * 1000, serverUrl = ""): JobAssignment | null {
  const runnerLabels = JSON.parse(runner.labels_json) as string[];
  for (const job of queuedCandidates(db, runner)) {
    const run = getRun(db, job.run_id);
    const repo = run ? getRepoById(db, run.repo_id) : null;
    if (!run || !repo) continue;
    // A run waiting on its concurrency group hands out nothing until the older run finishes.
    if (blockedByConcurrency(db, run)) continue;

    const siblings = listJobs(db, run.id);
    const contexts = baseContexts(db, repo, run, job, serverUrl);
    const verdict = eligibility(job, siblings, run, contexts);
    if (!verdict.ready) continue;
    if (verdict.skip) {
      finishJob(db, job.id, { conclusion: "skipped" });
      continue;
    }
    if (!labelsMatch(JSON.parse(job.labels_json) as string[], runnerLabels)) continue;
    if (!claimJobConcurrency(db, job, run.repo_id)) continue;

    const token = randomToken(JOB_TOKEN_PREFIX);
    const lease = iso(Math.min(leaseMs, MAX_JOB_TOKEN_AGE_MS));
    const claimed = db
      .query<JobRow, [number, string, string, string, number]>(
        `UPDATE workflow_jobs SET status = 'in_progress', runner_id = ?, runner_name = ?, token_hash = ?, lease_expires_at = ?,
           attempts = attempts + 1, started_at = COALESCE(started_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         WHERE id = ? AND status = 'queued' RETURNING *`,
      )
      .get(runner.id, runner.name, hashToken(token), lease, job.id);
    if (!claimed) continue; // another runner won the race; try the next job
    refreshRunStatus(db, run.id);
    touchRunner(db, runner.id);
    return { job: claimed, run, repo, token, lease_expires_at: lease };
  }
  return null;
}

/**
 * Job-level `concurrency:`. Only one job of a group runs in a repository at a time. With
 * `cancel-in-progress` the one already running is told to stop and this one goes ahead;
 * without it this one waits.
 */
function claimJobConcurrency(db: Database, job: JobRow, repoId: number): boolean {
  if (!job.concurrency_group) return true;
  const running = db
    .query<JobRow, [number, string, number]>(
      `SELECT j.* FROM workflow_jobs j JOIN workflow_runs r ON r.id = j.run_id
       WHERE r.repo_id = ? AND j.concurrency_group = ? AND j.status = 'in_progress' AND j.id <> ?`,
    )
    .all(repoId, job.concurrency_group, job.id);
  if (running.length === 0) return true;
  if (job.cancel_in_progress !== 1) return false;
  for (const other of running) {
    // A zeroed lease is how a cancel reaches a runner: it stops at its next heartbeat.
    db.query("UPDATE workflow_jobs SET lease_expires_at = '1970-01-01T00:00:00.000Z', error = COALESCE(error, ?) WHERE id = ?").run(
      `superseded by another job in concurrency group ${job.concurrency_group}`,
      other.id,
    );
  }
  return true;
}

/** Shared by bearer credentials and signed blob capabilities, including reads. */
export function jobTokenActive(job: JobRow, now = Date.now()): boolean {
  const started = Date.parse(job.started_at ?? job.created_at);
  const lease = Date.parse(job.lease_expires_at ?? "");
  return job.status === "in_progress" && !!job.token_hash && Number.isFinite(started) && started <= now &&
    now - started < MAX_JOB_TOKEN_AGE_MS && Number.isFinite(lease) && lease > now;
}

/** A credential belongs only to its current, live attempt. */
export function jobByToken(db: Database, token: string): JobRow | null {
  const hash = hashToken(token);
  const row = db.query<JobRow, [string]>("SELECT * FROM workflow_jobs WHERE token_hash = ?").get(hash);
  return row && row.token_hash && safeEqual(row.token_hash, hash) && jobTokenActive(row) ? row : null;
}

/** Runner reports retain the cancellation message, but never survive a retry or lease expiry. */
export function jobForAttempt(db: Database, id: number, runnerId: number, token: string): JobRow | null {
  const row = db.query<JobRow, [number]>("SELECT * FROM workflow_jobs WHERE id = ?").get(id);
  if (!row || row.runner_id !== runnerId || !row.token_hash || !safeEqual(row.token_hash, hashToken(token))) return null;
  if (jobTokenActive(row)) return row;
  const started = Date.parse(row.started_at ?? row.created_at);
  const cancelled = Date.parse(row.lease_expires_at ?? "") <= 0;
  return row.status === "in_progress" && cancelled && Number.isFinite(started) && started <= Date.now() && Date.now() - started < MAX_JOB_TOKEN_AGE_MS ? row : null;
}

export interface Heartbeat {
  ok: boolean;
  /** True once the run was cancelled: the runner stops the job and reports `cancelled`. */
  cancelled: boolean;
  lease_expires_at: string;
}

/** Extends a lease. A job whose lease was zeroed by a cancel is told to stop instead. */
export function heartbeat(db: Database, job: JobRow, runner: RunnerRow, leaseMs = LEASE_SECONDS * 1000): Heartbeat {
  touchRunner(db, runner.id);
  const current = db.query<JobRow, [number]>("SELECT * FROM workflow_jobs WHERE id = ?").get(job.id);
  if (!current || current.status !== "in_progress" || current.runner_id !== runner.id || !current.token_hash || !job.token_hash || !safeEqual(current.token_hash, job.token_hash)) {
    return { ok: false, cancelled: true, lease_expires_at: iso() };
  }
  if (current.lease_expires_at && Date.parse(current.lease_expires_at) <= 0) {
    return { ok: true, cancelled: true, lease_expires_at: current.lease_expires_at };
  }
  if (!jobTokenActive(current)) return { ok: false, cancelled: true, lease_expires_at: current.lease_expires_at ?? iso() };
  const expires = Date.parse(current.started_at ?? current.created_at) + MAX_JOB_TOKEN_AGE_MS;
  const lease = new Date(Math.min(Date.now() + leaseMs, expires)).toISOString();
  db.query("UPDATE workflow_jobs SET lease_expires_at = ? WHERE id = ?").run(lease, job.id);
  return { ok: true, cancelled: false, lease_expires_at: lease };
}

export interface StepReport {
  id: string;
  name: string;
  status?: string;
  outcome?: string;
  conclusion?: string;
  outputs?: Record<string, string>;
  started_at?: string;
  completed_at?: string;
}

export function reportSteps(db: Database, jobId: number, steps: StepReport[]): void {
  db.query("UPDATE workflow_jobs SET steps_json = ? WHERE id = ?").run(JSON.stringify(steps), jobId);
}

export interface Completion {
  conclusion: ConclusionValue;
  outputs?: Record<string, string>;
  steps?: StepReport[];
  error?: string;
}

/** Writes a job's conclusion and rolls the run's status up. Idempotent: a second report is ignored. */
export function finishJob(db: Database, jobId: number, result: Completion): JobRow | null {
  const row = db
    .query<JobRow, [string, string, string, string | null, number]>(
      `UPDATE workflow_jobs SET status = 'completed', conclusion = ?, outputs_json = ?, steps_json = COALESCE(?, steps_json), error = ?,
         lease_expires_at = NULL, token_hash = NULL, completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND status <> 'completed' RETURNING *`,
    )
    .get(
      result.conclusion,
      JSON.stringify(result.outputs ?? {}),
      result.steps ? JSON.stringify(result.steps) : (null as unknown as string),
      result.error ?? null,
      jobId,
    );
  if (row) {
    recordCallOutputs(db, row);
    refreshRunStatus(db, row.run_id);
  }
  return row ?? null;
}

/**
 * When the last job of a reusable-workflow call finishes, the call's own `outputs:` are evaluated
 * against that group's job outputs and stored, so a job that `needs:` the *calling* job reads what
 * the called workflow declared rather than a merge of its internals.
 */
function recordCallOutputs(db: Database, job: JobRow): void {
  if (!job.parent_key || !job.call_outputs_json) return;
  const group = db.query<JobRow, [number, string]>("SELECT * FROM workflow_jobs WHERE run_id = ? AND parent_key = ?").all(job.run_id, job.parent_key);
  if (group.some((row) => row.status !== "completed")) return;
  const jobs: Record<string, { result: string; outputs: Record<string, Json> }> = {};
  for (const row of group) {
    const key = row.exec_job_key ?? row.job_key;
    const existing = jobs[key];
    jobs[key] = {
      result: existing && existing.result !== "success" ? existing.result : (row.conclusion ?? "skipped"),
      outputs: { ...(existing?.outputs ?? {}), ...(JSON.parse(row.outputs_json) as Record<string, Json>) },
    };
  }
  const outputs = callOutputs(JSON.parse(job.call_outputs_json) as Record<string, string>, jobs);
  if (Object.keys(outputs).length === 0) return;
  db.query("UPDATE workflow_jobs SET outputs_json = ? WHERE id = ?").run(
    JSON.stringify({ ...(JSON.parse(job.outputs_json) as Record<string, string>), ...outputs }),
    job.id,
  );
}

/**
 * Takes back jobs whose lease has expired. A runner that died costs one job and no operator action:
 * the job is queued again, up to `MAX_JOB_ATTEMPTS`, after which it is failed so it cannot loop.
 */
export function sweepLeases(db: Database, now = new Date()): { requeued: number; failed: number } {
  const stale = db
    .query<JobRow, [string]>("SELECT * FROM workflow_jobs WHERE status = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?")
    .all(now.toISOString());
  let requeued = 0;
  let failed = 0;
  for (const job of stale) {
    // A cancel zeroes the lease; the job is cancelled rather than retried.
    if (Date.parse(job.lease_expires_at ?? "") <= 0) {
      finishJob(db, job.id, { conclusion: "cancelled", error: "the run was cancelled" });
      failed++;
      continue;
    }
    if (job.attempts >= MAX_JOB_ATTEMPTS) {
      finishJob(db, job.id, { conclusion: "failure", error: `the runner stopped responding after ${job.attempts} attempts` });
      failed++;
      continue;
    }
    db.query(
      `UPDATE workflow_jobs SET status = 'queued', runner_id = NULL, runner_name = NULL, token_hash = NULL, lease_expires_at = NULL, started_at = NULL
       WHERE id = ? AND status = 'in_progress'`,
    ).run(job.id);
    refreshRunStatus(db, job.run_id);
    requeued++;
  }
  // A runner that has not been seen for four leases is shown as offline.
  db.query("UPDATE runners SET status = 'offline' WHERE status = 'online' AND (last_seen_at IS NULL OR last_seen_at <= ?)").run(
    new Date(now.getTime() - 4 * LEASE_SECONDS * 1000).toISOString(),
  );
  return { requeued, failed };
}

/** Runs `sweepLeases` on a timer. Started with the server; stopping it is what tests do. */
export class LeaseSweeper {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private db: Database,
    private intervalMs = 10_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        sweepLeases(this.db);
      } catch (err) {
        console.error("lease sweep failed:", err);
      }
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
