/**
 * The runner protocol: plain JSON on the same port as everything else, authenticated by the
 * runner's own bearer token.
 *
 * It is mounted outside the `/api/v1` sub-app because a runner token is not a user token — the
 * ordinary authenticator would reject it before these routes were reached.
 */
import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import type { Json } from "../actions/expr.ts";
import { getUserById } from "../services/users.ts";
import {
  ACQUIRE_TIMEOUT_MS,
  acquireJob,
  needsContext,
  secretsForJob,
  heartbeat,
  finishJob,
  registerRunner,
  reportSteps,
  runnerByToken,
  type JobAssignment,
  type RunnerRow,
} from "../services/runners.ts";
import { appendLogs, getJob, listJobs, type JobRow } from "../services/runs.ts";
import { listVariables } from "../services/secrets.ts";
import { ApiError, parseBody, unauthorized } from "./errors.ts";
import { ctxOf } from "./access.ts";

export const runnersRouter = new Hono<AppEnv>();

const registerBody = z.object({
  registration_token: z.string().min(1).max(200),
  name: z.string().min(1).max(100),
  labels: z.array(z.string().min(1).max(60)).max(30).optional(),
  ephemeral: z.boolean().optional(),
});
const logsBody = z.object({
  lines: z.array(z.object({ line: z.string(), stream: z.enum(["stdout", "stderr"]).optional() })).max(2000),
});
const stepSchema = z.object({
  id: z.string().max(200),
  name: z.string().max(400),
  status: z.string().max(40).optional(),
  outcome: z.string().max(40).optional(),
  conclusion: z.string().max(40).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  started_at: z.string().max(40).optional(),
  completed_at: z.string().max(40).optional(),
});
const stepsBody = z.object({ steps: z.array(stepSchema).max(500) });
const completeBody = z.object({
  conclusion: z.enum(["success", "failure", "cancelled", "skipped", "timed_out"]),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(stepSchema).max(500).optional(),
  error: z.string().max(4000).optional(),
});

type RunnerContext = Parameters<typeof ctxOf>[0];

/** The runner behind this request. A bad or missing token is a 401, never a hint about which. */
function requireRunner(c: RunnerContext): RunnerRow {
  const header = c.req.header("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const runner = token ? runnerByToken(ctxOf(c).db, token) : null;
  if (!runner) throw unauthorized("Invalid runner token");
  return runner;
}

/** A job this runner currently holds. Someone else's job is a 404: a runner learns nothing about it. */
function requireOwnJob(c: RunnerContext, runner: RunnerRow): JobRow {
  const id = Number(c.req.param("id"));
  const job = Number.isSafeInteger(id) ? getJob(ctxOf(c).db, id) : null;
  if (!job || job.runner_id !== runner.id) throw new ApiError(404, "not_found", "Job not found");
  return job;
}

runnersRouter.post("/register", async (c) => {
  const ctx = ctxOf(c);
  const body = await parseBody(c, registerBody);
  const { runner, token } = registerRunner(ctx.db, body.registration_token, { name: body.name, labels: body.labels, ephemeral: body.ephemeral });
  return c.json({ id: runner.id, name: runner.name, labels: JSON.parse(runner.labels_json) as string[], token }, 201);
});

/**
 * Long-polls for work. The request is held open for `ACQUIRE_TIMEOUT_MS` and answers 204 when
 * nothing arrived, so an idle runner costs one open connection and no busy loop.
 */
const acquireBody = z.object({ wait_ms: z.number().int().min(0).max(ACQUIRE_TIMEOUT_MS).optional() });

runnersRouter.post("/jobs/acquire", async (c) => {
  const ctx = ctxOf(c);
  const runner = requireRunner(c);
  const wait = (await parseBody(c, acquireBody).catch(() => ({ wait_ms: undefined }))).wait_ms ?? ACQUIRE_TIMEOUT_MS;
  const deadline = Date.now() + wait;
  for (;;) {
    const assignment = acquireJob(ctx.db, runner);
    if (assignment) return c.json(assignmentJson(c, assignment));
    if (Date.now() >= deadline || c.req.raw.signal.aborted) return c.body(null, 204);
    await Bun.sleep(500);
  }
});

runnersRouter.post("/jobs/:id/lease", (c) => {
  const runner = requireRunner(c);
  const job = requireOwnJob(c, runner);
  return c.json(heartbeat(ctxOf(c).db, job, runner));
});

runnersRouter.post("/jobs/:id/logs", async (c) => {
  const runner = requireRunner(c);
  const job = requireOwnJob(c, runner);
  const body = await parseBody(c, logsBody);
  const next = appendLogs(ctxOf(c).db, job.id, body.lines);
  return c.json({ ok: true, next_seq: next });
});

runnersRouter.post("/jobs/:id/steps", async (c) => {
  const runner = requireRunner(c);
  const job = requireOwnJob(c, runner);
  reportSteps(ctxOf(c).db, job.id, (await parseBody(c, stepsBody)).steps);
  return c.json({ ok: true });
});

runnersRouter.post("/jobs/:id/complete", async (c) => {
  const runner = requireRunner(c);
  const job = requireOwnJob(c, runner);
  const body = await parseBody(c, completeBody);
  const done = finishJob(ctxOf(c).db, job.id, body);
  return c.json({ ok: true, status: done?.status ?? "completed", conclusion: done?.conclusion ?? body.conclusion });
});

/**
 * Everything the runner needs and nothing it does not: the workflow source (it re-parses and
 * re-plans), the contexts including this job's secrets, and the URLs and token for the artifact and
 * cache services.
 */
function assignmentJson(c: RunnerContext, assignment: JobAssignment) {
  const ctx = ctxOf(c);
  const { job, run, repo, token } = assignment;
  const actor = run.actor_id ? getUserById(ctx.db, run.actor_id) : null;
  return {
    job: {
      id: job.id,
      run_id: job.run_id,
      name: job.name,
      job_key: job.job_key,
      leg_id: job.leg_id,
      matrix: JSON.parse(job.matrix_json) as Json,
      labels: JSON.parse(job.labels_json) as string[],
      attempt: job.attempts,
      // What to run inside `workflow_content`: for a job that came out of a reusable workflow this
      // is the job as *that* workflow names it, not the prefixed key the run knows it by.
      exec: { job_key: job.exec_job_key ?? job.job_key, leg_id: job.exec_leg_id ?? job.leg_id },
      parent_key: job.parent_key,
    },
    run: {
      id: run.id,
      number: run.run_number,
      attempt: run.run_attempt,
      event: run.event,
      event_payload: JSON.parse(run.event_payload) as Json,
      ref: run.ref,
      sha: run.sha,
      head_branch: run.head_branch,
      workflow_path: run.workflow_path,
      workflow_name: run.workflow_name,
      actor: actor?.username ?? "",
      secrets_allowed: run.secrets_allowed === 1,
    },
    repository: {
      id: repo.id,
      full_name: `${repo.owner}/${repo.name}`,
      owner: repo.owner,
      name: repo.name,
      clone_url: `${ctx.url}/${repo.owner}/${repo.name}.git`,
      default_branch: repo.default_branch,
    },
    // A called job carries its own source; everything else runs the run's workflow.
    workflow_content: job.workflow_content ?? run.workflow_content,
    workflow_path: job.workflow_path ?? run.workflow_path,
    contexts: jobContexts(c, assignment, actor?.username ?? ""),
    token,
    server_url: ctx.url,
    api_url: `${ctx.url}/api/v1`,
    results_url: `${ctx.url}/api/v1/actions-results`,
    cache_url: `${ctx.url}/api/v1/actions-cache/`,
    lease_expires_at: assignment.lease_expires_at,
  };
}

function jobContexts(c: RunnerContext, assignment: JobAssignment, actor: string): Record<string, Json> {
  const ctx = ctxOf(c);
  const { run, repo, job, token } = assignment;
  // A fork pull request gets no secrets at all, and a called workflow only what it was passed.
  const secrets = secretsForJob(ctx.db, repo, run, job);
  return {
    github: {
      event_name: run.event,
      event: JSON.parse(run.event_payload) as Json,
      ref: run.ref,
      ref_name: run.ref.replace(/^refs\/(heads|tags)\//, ""),
      ref_type: run.ref.startsWith("refs/tags/") ? "tag" : "branch",
      head_ref: run.event === "pull_request" ? run.head_branch : null,
      base_ref: run.head_branch,
      sha: run.sha,
      repository: `${repo.owner}/${repo.name}`,
      repository_owner: repo.owner,
      repository_id: String(repo.id),
      workspace: "",
      actor,
      triggering_actor: actor,
      workflow: run.workflow_name,
      workflow_ref: `${repo.owner}/${repo.name}/${run.workflow_path}@${run.ref}`,
      job: job.job_key,
      job_workflow_sha: run.sha,
      run_id: String(run.id),
      run_number: String(run.run_number),
      run_attempt: String(run.run_attempt),
      server_url: ctx.url,
      api_url: `${ctx.url}/api/v1`,
      graphql_url: "",
      token,
      action: "",
      retention_days: "90",
    },
    vars: listVariables(ctx.db, repo),
    secrets: { ...secrets, GITHUB_TOKEN: token },
    needs: needsFor(ctx.db, run.id, job.id),
    inputs: JSON.parse(job.inputs_json) as Json,
  };
}

function needsFor(db: Database, runId: number, selfId: number): Json {
  return needsContext(listJobs(db, runId).filter((sibling) => sibling.id !== selfId)) as Json;
}
