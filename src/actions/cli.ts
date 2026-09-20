/**
 * `buhtig actions` — validate and run workflows from a working tree, without a server.
 *
 * This is the engine's front door: the same parser, planner and executor the runner will use, so a
 * workflow that runs here is a workflow the server can schedule.
 */
import { parseArgs } from "node:util";
import { basename, resolve } from "node:path";
import { git } from "../git/exec.ts";
import { type TriggerEvent, matchesTrigger } from "./events.ts";
import { type Conclusion, runJob } from "./exec.ts";
import { type Contexts, type Json, evaluateCondition, evaluateEnv } from "./expr.ts";
import { type PlannedJob, planWorkflow } from "./plan.ts";
import { type LoadedWorkflow, loadWorkflowsFromDir } from "./workflows.ts";

const USAGE = `buhtig actions — GitHub Actions workflows, run locally

Usage:
  buhtig actions list     [--dir .]
  buhtig actions validate [--dir .]
  buhtig actions run      [--dir .] [--workflow ci.yml] [--job build] [--event push]
                          [--ref refs/heads/main] [--secret K=V] [--var K=V] [--env K=V]

  --dir        repo to read .github/workflows from (default: the current directory)
  --workflow   only this workflow file (name or path); default: every triggered one
  --job        only this job id; default: every job, in \`needs\` order
  --event      event name to simulate (default: push)
  --ref        ref the event is on (default: the checked-out branch)
  --secret     a secret, repeatable; values are masked in the logs
  --var        a \`vars\` entry, repeatable
  --env        extra environment for every step, repeatable
`;

function pairs(values: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of values ?? []) {
    const eq = entry.indexOf("=");
    if (eq > 0) out[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return out;
}

function printDiagnostics(workflows: LoadedWorkflow[]): number {
  let bad = 0;
  for (const workflow of workflows) {
    if (workflow.errors.length === 0) continue;
    bad++;
    for (const error of workflow.errors) {
      const where = error.line ? ` (line ${error.line}, col ${error.col})` : "";
      console.error(`${workflow.path}${where}: ${error.message}`);
    }
  }
  return bad;
}

/** The `github` context for a local run, read from the working tree. */
async function githubContext(dir: string, event: string, ref: string, sha: string): Promise<Json> {
  const actor = (await git(["config", "user.name"], { cwd: dir })).stdout.trim() || "buhtig";
  const repository = `local/${basename(resolve(dir))}`;
  return {
    event_name: event,
    event: {},
    ref,
    ref_name: ref.replace(/^refs\/(heads|tags)\//, ""),
    ref_type: ref.startsWith("refs/tags/") ? "tag" : "branch",
    sha,
    repository,
    repository_owner: "local",
    workspace: resolve(dir),
    actor,
    triggering_actor: actor,
    workflow: "",
    job: "",
    run_id: "1",
    run_number: "1",
    run_attempt: "1",
    server_url: "http://localhost:7070",
    api_url: "http://localhost:7070/api/v1",
    token: "",
    action: "",
    job_workflow_sha: sha,
  };
}

export async function runActionsCli(argv: string[]): Promise<void> {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    process.exit(command ? 0 : 2);
  }
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      dir: { type: "string" },
      workflow: { type: "string" },
      job: { type: "string" },
      event: { type: "string" },
      ref: { type: "string" },
      secret: { type: "string", multiple: true },
      var: { type: "string", multiple: true },
      env: { type: "string", multiple: true },
    },
  });
  const dir = resolve(values.dir ?? ".");
  const workflows = await loadWorkflowsFromDir(dir);

  if (command === "validate") {
    const bad = printDiagnostics(workflows);
    console.log(`${workflows.length} workflow(s), ${bad} with errors`);
    process.exit(bad === 0 ? 0 : 1);
  }

  if (command === "list") {
    printDiagnostics(workflows);
    for (const workflow of workflows) {
      console.log(`${workflow.path}  ${workflow.name}`);
      if (!workflow.template || !workflow.model) continue;
      console.log(`  on: ${Object.keys(workflow.template.events).join(", ")}`);
      for (const job of workflow.model.jobs) console.log(`  job: ${job.id}`);
    }
    return;
  }

  if (command !== "run") {
    console.error(`unknown actions command: ${command}`);
    process.exit(2);
  }

  const head = (await git(["rev-parse", "HEAD"], { cwd: dir })).stdout.trim() || "0".repeat(40);
  const branch = (await git(["symbolic-ref", "--quiet", "HEAD"], { cwd: dir })).stdout.trim();
  const ref = values.ref ?? branch ?? "refs/heads/main";
  const event: TriggerEvent = { name: values.event ?? "push", ref };
  const github = await githubContext(dir, event.name, ref, head);
  const secrets = pairs(values.secret);
  const contexts: Contexts = { github, vars: pairs(values.var), secrets, needs: {}, inputs: {} };

  const selected = workflows.filter((w) => {
    if (values.workflow && w.path !== values.workflow && basename(w.path) !== values.workflow && w.name !== values.workflow) return false;
    return w.template && matchesTrigger(w.template, event);
  });
  if (printDiagnostics(workflows) > 0 && selected.length === 0) process.exit(1);
  if (selected.length === 0) {
    console.error(`no workflow matches ${event.name} on ${ref}`);
    process.exit(1);
  }

  let failed = false;
  for (const workflow of selected) {
    const plan = planWorkflow(workflow.model!, contexts);
    for (const error of plan.errors) console.error(`${workflow.path}: ${error}`);
    if (plan.errors.length > 0) {
      failed = true;
      continue;
    }
    const jobs = values.job ? plan.jobs.filter((job) => job.key === values.job || job.id === values.job) : plan.jobs;
    if (jobs.length === 0) {
      console.error(`${workflow.path}: no job named ${values.job}`);
      failed = true;
      continue;
    }
    // Outputs of completed jobs, so a later job's `needs` context is real.
    const needs: Record<string, Json> = {};
    for (const job of jobs) {
      const jobContexts = { ...contexts, needs };
      if (job.if && !evaluateCondition(job.if, { contexts: jobContexts, status: failed ? "failure" : "success" })) {
        console.log(`\n=== ${workflow.name} / ${job.name}: skipped`);
        needs[job.key] = { result: "skipped", outputs: {} };
        continue;
      }
      const workflowEnv = evaluateEnv(workflow.model!.env, { contexts: jobContexts });
      const result = await runOne(workflow, job, jobContexts, dir, pairs(values.env), workflowEnv);
      needs[job.key] = { result: result.conclusion, outputs: result.outputs };
      if (result.conclusion === "failure") failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}

async function runOne(
  workflow: LoadedWorkflow,
  job: PlannedJob,
  contexts: Contexts,
  dir: string,
  env: Record<string, string>,
  workflowEnv: Record<string, string>,
): Promise<{ conclusion: Conclusion; outputs: Record<string, string> }> {
  console.log(`\n=== ${workflow.name} / ${job.name}`);
  const result = await runJob(job, {
    workspace: dir,
    contexts,
    env,
    workflowEnv,
    cacheDir: resolve(dir, ".buhtig-actions-cache"),
    registry: Bun.env.BUHTIG_ACTIONS_REGISTRY,
    allow: Bun.env.BUHTIG_ACTIONS_ALLOW?.split(",").map((s) => s.trim()).filter(Boolean),
    onLog: (line) => console.log(line),
  });
  for (const step of result.steps) console.log(`  ${step.conclusion.padEnd(8)} ${step.name}`);
  console.log(`=== ${job.name}: ${result.conclusion}`);
  return { conclusion: result.conclusion, outputs: result.outputs };
}
