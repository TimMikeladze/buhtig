/**
 * The GitHub-shaped `/actions/*` surface: runs, jobs, logs, artifacts, caches, secrets, variables
 * and runners. The shapes follow GitHub's so tooling written against it keeps working, and the UI
 * that comes next has nothing private to reach for — it reads exactly these routes.
 *
 * Access follows the repo: reading a run needs read, re-running or cancelling needs write, and
 * anything to do with secrets or runners needs admin.
 */
import { Hono } from "hono";
import { z } from "zod";
import { dispatchInputs } from "../actions/model.ts";
import { loadWorkflowsFromCommit } from "../actions/workflows.ts";
import type { AppEnv } from "../server.ts";
import {
  deleteArtifact,
  deleteCache,
  getArtifact,
  getCache,
  listCaches,
  listRepoArtifacts,
  type ArtifactRow,
  type CacheRow,
} from "../services/artifacts.ts";
import { git } from "../git/exec.ts";
import { repoDir, type Repo } from "../services/repos.ts";
import { createRegistrationToken, deleteRunner, listRunners, runnerJson, type ScopeType } from "../services/runners.ts";
import {
  cancelRun,
  dispatchRun,
  getJob,
  getRunForRepo,
  listJobs,
  listRuns,
  countRuns,
  readLogs,
  rerun,
  type JobRow,
  type RunRow,
} from "../services/runs.ts";
import {
  deleteSecret,
  deleteVariable,
  listSecrets,
  listVariableInfos,
  orgScope,
  repoScope,
  setSecret,
  setVariable,
  type Scope,
} from "../services/secrets.ts";
import { getUserById } from "../services/users.ts";
import { callerOf, ctxOf, loadOrg, parseId, requireOrgOwner, requireRepo } from "./access.ts";
import { forbidden, notFound, parseBody } from "./errors.ts";
import { pageParams, setPageLinks } from "./paginate.ts";

export const actionsRouter = new Hono<AppEnv>();

type C = Parameters<typeof requireRepo>[0];

const read = (c: C) => requireRepo(c, c.req.param("owner"), c.req.param("repo"), "read").repo;
const write = (c: C) => requireRepo(c, c.req.param("owner"), c.req.param("repo"), "write").repo;
const admin = (c: C) => requireRepo(c, c.req.param("owner"), c.req.param("repo"), "admin").repo;

const secretBody = z.object({ value: z.string().max(64 * 1024) });
const nameParam = z.string().min(1).max(100);

/* -------------------------------------------------------------- workflows */

/** The workflows as they are on the default branch right now, with the last run of each. */
actionsRouter.get("/repos/:owner/:repo/actions/workflows", async (c) => {
  const repo = read(c);
  const ctx = ctxOf(c);
  const dir = repoDir(ctx.dataDir, repo);
  const head = (await git(["rev-parse", repo.default_branch], { cwd: dir })).stdout.trim();
  const workflows = head ? await loadWorkflowsFromCommit(dir, head) : [];
  const list = workflows.map((workflow) => {
    const last = listRuns(ctx.db, repo.id, { workflowPath: workflow.path }, 1)[0];
    // `dispatch` is what the "Run workflow" form is built from: null when the workflow has no
    // `workflow_dispatch`, and an empty object when it has one that takes no inputs.
    const dispatch = workflow.model ? dispatchInputs(workflow.model) : null;
    return {
      id: workflow.path,
      name: workflow.name,
      path: workflow.path,
      state: workflow.errors.length > 0 ? "invalid" : "active",
      errors: workflow.errors,
      dispatch,
      last_run: last ? runJson(ctx.db, repo, last) : null,
    };
  });
  return c.json({ total_count: list.length, workflows: list });
});

const dispatchBody = z.object({
  ref: z.string().min(1).max(200).optional(),
  inputs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

/** Starts a run by hand. Needs write, like pushing the branch that would have started it. */
actionsRouter.post("/repos/:owner/:repo/actions/workflows/:workflow/dispatches", async (c) => {
  const repo = write(c);
  const ctx = ctxOf(c);
  const body = await parseBody(c, dispatchBody);
  const run = await dispatchRun(ctx, repo, {
    workflow: decodeURIComponent(c.req.param("workflow") ?? ""),
    ref: body.ref ?? repo.default_branch,
    inputs: body.inputs,
    actorId: callerOf(c)?.id ?? null,
  });
  return c.json(runJson(ctx.db, repo, run), 201);
});

/* ------------------------------------------------------------------- runs */

actionsRouter.get("/repos/:owner/:repo/actions/runs", (c) => {
  const repo = read(c);
  const { db } = ctxOf(c);
  const { page, perPage } = pageParams(c);
  const filter = {
    workflowPath: c.req.query("workflow"),
    branch: c.req.query("branch"),
    event: c.req.query("event"),
    status: c.req.query("status"),
  };
  const rows = listRuns(db, repo.id, filter, perPage + 1, (page - 1) * perPage);
  setPageLinks(c, page, perPage, rows.length > perPage);
  return c.json({ total_count: countRuns(db, repo.id), workflow_runs: rows.slice(0, perPage).map((run) => runJson(db, repo, run)) });
});

actionsRouter.get("/repos/:owner/:repo/actions/runs/:id", (c) => {
  const repo = read(c);
  const { db } = ctxOf(c);
  return c.json(runJson(db, repo, loadRun(c, repo)));
});

actionsRouter.get("/repos/:owner/:repo/actions/runs/:id/jobs", (c) => {
  const repo = read(c);
  const { db } = ctxOf(c);
  const jobs = listJobs(db, loadRun(c, repo).id);
  return c.json({ total_count: jobs.length, jobs: jobs.map(jobJson) });
});

actionsRouter.post("/repos/:owner/:repo/actions/runs/:id/rerun", (c) => {
  const repo = write(c);
  const { db } = ctxOf(c);
  return c.json(runJson(db, repo, rerun(db, loadRun(c, repo))), 201);
});

actionsRouter.post("/repos/:owner/:repo/actions/runs/:id/cancel", (c) => {
  const repo = write(c);
  const { db } = ctxOf(c);
  const run = loadRun(c, repo);
  cancelRun(db, run.id);
  return c.json(runJson(db, repo, getRunForRepo(db, repo.id, run.id) as RunRow), 202);
});

actionsRouter.delete("/repos/:owner/:repo/actions/runs/:id", (c) => {
  const repo = admin(c);
  const { db } = ctxOf(c);
  db.query("DELETE FROM workflow_runs WHERE id = ?").run(loadRun(c, repo).id);
  return c.body(null, 204);
});

/* ------------------------------------------------------------------- jobs */

actionsRouter.get("/repos/:owner/:repo/actions/jobs/:id", (c) => {
  const repo = read(c);
  return c.json(jobJson(loadJob(c, repo)));
});

/**
 * A job's log. Plain text by default, which is what tooling expects; `?format=json&after=<seq>`
 * gives the UI the lines it has not shown yet, so a running job streams without re-reading.
 */
actionsRouter.get("/repos/:owner/:repo/actions/jobs/:id/logs", (c) => {
  const repo = read(c);
  const { db } = ctxOf(c);
  const job = loadJob(c, repo);
  const after = Number(c.req.query("after") ?? -1);
  const lines = readLogs(db, job.id, Number.isSafeInteger(after) ? after : -1);
  if (c.req.query("format") === "json") {
    return c.json({ job_id: job.id, status: job.status, conclusion: job.conclusion, lines, next: lines.at(-1)?.seq ?? after });
  }
  return c.text(lines.map((line) => line.line).join("\n"));
});

/* -------------------------------------------------------------- artifacts */

actionsRouter.get("/repos/:owner/:repo/actions/artifacts", (c) => {
  const repo = read(c);
  const { page, perPage } = pageParams(c);
  const rows = listRepoArtifacts(ctxOf(c).db, repo.id, perPage + 1, (page - 1) * perPage);
  setPageLinks(c, page, perPage, rows.length > perPage);
  return c.json({ total_count: rows.length, artifacts: rows.slice(0, perPage).map(artifactJson) });
});

actionsRouter.get("/repos/:owner/:repo/actions/artifacts/:id", (c) => {
  const repo = read(c);
  return c.json(artifactJson(loadArtifact(c, repo)));
});

actionsRouter.get("/repos/:owner/:repo/actions/artifacts/:id/zip", async (c) => {
  const repo = read(c);
  const artifact = loadArtifact(c, repo);
  const file = Bun.file(artifact.path);
  if (!(await file.exists())) throw notFound("Artifact content is gone");
  return new Response(file, {
    headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${artifact.name}.zip"` },
  });
});

actionsRouter.delete("/repos/:owner/:repo/actions/artifacts/:id", async (c) => {
  const repo = write(c);
  await deleteArtifact(ctxOf(c).db, loadArtifact(c, repo));
  return c.body(null, 204);
});

/* ----------------------------------------------------------------- caches */

actionsRouter.get("/repos/:owner/:repo/actions/caches", (c) => {
  const repo = read(c);
  const { page, perPage } = pageParams(c);
  const rows = listCaches(ctxOf(c).db, repo.id, perPage + 1, (page - 1) * perPage);
  setPageLinks(c, page, perPage, rows.length > perPage);
  return c.json({ total_count: rows.length, actions_caches: rows.slice(0, perPage).map(cacheJson) });
});

actionsRouter.delete("/repos/:owner/:repo/actions/caches/:id", async (c) => {
  const repo = write(c);
  const { db } = ctxOf(c);
  const entry = getCache(db, parseId(c.req.param("id")));
  if (!entry || entry.repo_id !== repo.id) throw notFound("Cache entry not found");
  await deleteCache(db, entry);
  return c.body(null, 204);
});

/* ------------------------------------------------- secrets and variables */

for (const kind of ["secrets", "variables"] as const) {
  actionsRouter.get(`/repos/:owner/:repo/actions/${kind}`, (c) => c.json(listScoped(c, repoScope(admin(c)), kind)));
  actionsRouter.put(`/repos/:owner/:repo/actions/${kind}/:name`, async (c) => setScoped(c, repoScope(admin(c)), kind));
  actionsRouter.delete(`/repos/:owner/:repo/actions/${kind}/:name`, (c) => removeScoped(c, repoScope(admin(c)), kind));

  actionsRouter.get(`/orgs/:org/actions/${kind}`, (c) => c.json(listScoped(c, orgScope(requireOrgAdmin(c).id), kind)));
  actionsRouter.put(`/orgs/:org/actions/${kind}/:name`, async (c) => setScoped(c, orgScope(requireOrgAdmin(c).id), kind));
  actionsRouter.delete(`/orgs/:org/actions/${kind}/:name`, (c) => removeScoped(c, orgScope(requireOrgAdmin(c).id), kind));
}

function listScoped(c: C, scope: Scope, kind: "secrets" | "variables") {
  const { db } = ctxOf(c);
  return kind === "secrets"
    ? { total_count: listSecrets(db, scope).length, secrets: listSecrets(db, scope) }
    : { total_count: listVariableInfos(db, scope).length, variables: listVariableInfos(db, scope) };
}

async function setScoped(c: C, scope: Scope, kind: "secrets" | "variables") {
  const { db } = ctxOf(c);
  const name = nameParam.parse(c.req.param("name"));
  const { value } = await parseBody(c, secretBody);
  const record = kind === "secrets" ? setSecret(db, scope, name, value) : setVariable(db, scope, name, value);
  return c.json(record, 201);
}

function removeScoped(c: C, scope: Scope, kind: "secrets" | "variables") {
  const { db } = ctxOf(c);
  const name = nameParam.parse(c.req.param("name"));
  if (kind === "secrets") deleteSecret(db, scope, name);
  else deleteVariable(db, scope, name);
  return c.body(null, 204);
}

/* ---------------------------------------------------------------- runners */

const registrationBody = z.object({ scope: z.enum(["instance", "org", "repo"]).optional() });

actionsRouter.get("/repos/:owner/:repo/actions/runners", (c) => {
  const repo = admin(c);
  const { db } = ctxOf(c);
  const rows = [...listRunners(db, { type: "repo", id: String(repo.id) }), ...listRunners(db, { type: "instance" })];
  if (repo.owner_org_id) rows.push(...listRunners(db, { type: "org", id: repo.owner_org_id }));
  return c.json({ total_count: rows.length, runners: rows.map(runnerJson) });
});

/**
 * A one-shot token a runner exchanges for its own. Repo admins get a repo-scoped token; an instance
 * admin may ask for one that any repo's jobs can be taken by.
 */
actionsRouter.post("/repos/:owner/:repo/actions/runners/registration-token", async (c) => {
  const repo = admin(c);
  const { db } = ctxOf(c);
  const body = await parseBody(c, registrationBody).catch(() => ({ scope: undefined }));
  const requested = (body.scope ?? "repo") as ScopeType;
  const user = callerOf(c);
  if (requested !== "repo" && !user?.is_admin) throw forbidden("Only an instance admin can create a wider runner token");
  const scope =
    requested === "repo"
      ? { type: "repo" as const, id: String(repo.id) }
      : requested === "org"
        ? { type: "org" as const, id: repo.owner_org_id ?? "" }
        : { type: "instance" as const };
  if (scope.type === "org" && !scope.id) throw forbidden("This repository is not owned by an org");
  return c.json(createRegistrationToken(db, scope), 201);
});

actionsRouter.delete("/repos/:owner/:repo/actions/runners/:id", (c) => {
  const repo = admin(c);
  const { db } = ctxOf(c);
  const id = parseId(c.req.param("id"));
  const mine = listRunners(db, { type: "repo", id: String(repo.id) }).some((runner) => runner.id === id);
  if (!mine) throw notFound("Runner not found");
  deleteRunner(db, id);
  return c.body(null, 204);
});

/* ------------------------------------------------------------------ shapes */

function loadRun(c: C, repo: Repo): RunRow {
  const run = getRunForRepo(ctxOf(c).db, repo.id, parseId(c.req.param("id")));
  if (!run) throw notFound("Workflow run not found");
  return run;
}

function loadJob(c: C, repo: Repo): JobRow {
  const { db } = ctxOf(c);
  const job = getJob(db, parseId(c.req.param("id")));
  const run = job ? getRunForRepo(db, repo.id, job.run_id) : null;
  if (!job || !run) throw notFound("Job not found");
  return job;
}

function loadArtifact(c: C, repo: Repo): ArtifactRow {
  const artifact = getArtifact(ctxOf(c).db, parseId(c.req.param("id")));
  if (!artifact || artifact.repo_id !== repo.id) throw notFound("Artifact not found");
  return artifact;
}

function requireOrgAdmin(c: C) {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  return org;
}

function runJson(db: Parameters<typeof getUserById>[0], repo: Repo, run: RunRow) {
  const actor = run.actor_id ? getUserById(db, run.actor_id) : null;
  return {
    id: run.id,
    name: run.workflow_name,
    workflow_path: run.workflow_path,
    run_number: run.run_number,
    run_attempt: run.run_attempt,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    head_branch: run.head_branch,
    head_sha: run.sha,
    actor: actor ? { username: actor.username } : null,
    repository: `${repo.owner}/${repo.name}`,
    created_at: run.created_at,
    started_at: run.started_at,
    completed_at: run.completed_at,
  };
}

function jobJson(job: JobRow) {
  return {
    id: job.id,
    run_id: job.run_id,
    name: job.name,
    job_key: job.job_key,
    matrix: JSON.parse(job.matrix_json) as unknown,
    needs: JSON.parse(job.needs_json) as unknown,
    labels: JSON.parse(job.labels_json) as unknown,
    status: job.status,
    conclusion: job.conclusion,
    runner_name: job.runner_name,
    attempts: job.attempts,
    steps: JSON.parse(job.steps_json) as unknown,
    outputs: JSON.parse(job.outputs_json) as unknown,
    error: job.error,
    started_at: job.started_at,
    completed_at: job.completed_at,
  };
}

function artifactJson(artifact: ArtifactRow) {
  return {
    id: artifact.id,
    run_id: artifact.run_id,
    name: artifact.name,
    size_in_bytes: artifact.size,
    digest: artifact.digest,
    expires_at: artifact.expires_at,
    created_at: artifact.created_at,
  };
}

function cacheJson(entry: CacheRow) {
  return {
    id: entry.id,
    ref: entry.scope,
    key: entry.key,
    version: entry.version,
    size_in_bytes: entry.size,
    created_at: entry.created_at,
    last_accessed_at: entry.last_used_at,
  };
}
