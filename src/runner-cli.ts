/**
 * `buhtig runner` — the daemon that drains the queue.
 *
 * It holds no state. It long-polls for a job, re-parses and re-plans the workflow the server sent
 * (so it needs no repo access to know what to do), executes the leg it was given, streams the log
 * back and reports a conclusion. Killing it costs the one job it held: the lease expires and the
 * server queues that job again.
 *
 * Adding capacity is running this again, anywhere that can reach the server.
 */
import { parseArgs } from "node:util";
import { hostname } from "node:os";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { backendFor, type BackendChoice } from "./actions/backend.ts";
import { Masker, runJob, type StepResult } from "./actions/exec.ts";
import { collectProcess, positiveTimeout } from "./actions/execution.ts";
import type { Contexts, Json } from "./actions/expr.ts";
import { evaluateEnv, evaluateString } from "./actions/expr.ts";
import { planWorkflow } from "./actions/plan.ts";
import { parseWorkflowFile } from "./actions/workflows.ts";
import { gitEnv } from "./git/exec.ts";
import { LogShipper } from "./runner-logs.ts";

const USAGE = `buhtig runner — run queued Actions jobs from a buhtig server

Usage:
  buhtig runner --url http://buhtig:7070 --token <runner token> [options]
  buhtig runner --url http://buhtig:7070 --registration-token <token> --name ci-1

  --url                  base URL of the buhtig server (or $BUHTIG_URL)
  --token                this runner's token (or $BUHTIG_RUNNER_TOKEN)
  --registration-token   one-shot token to register with; prints the runner token
  --name                 runner name (default: this host's name)
  --labels               extra labels, comma separated; "self-hosted" is always present
  --data                 work directory (default ./buhtig-runner)
  --backend              docker (default) or host
  --image                label=image mapping for the container backend, repeatable
                         (default: ubuntu-latest=catthehacker/ubuntu:act-22.04)
  --writable-root        do not run the job container with a read-only root filesystem
  --unsafe-host          allow --backend host: steps then run as processes on this machine
  --jobs                 how many jobs to run at once (default 1)
  --once                 run one job and exit
`;

const HEARTBEAT_MS = 20_000;
const IDLE_BACKOFF_MS = 1_000;

interface Options {
  url: string;
  token: string;
  dataDir: string;
  backend: BackendChoice;
  images: Record<string, string>;
  writableRoot: boolean;
  jobs: number;
  once: boolean;
}

interface Assignment {
  job: {
    id: number;
    run_id: number;
    name: string;
    job_key: string;
    leg_id: string;
    matrix: Json;
    labels: string[];
    attempt: number;
    /** The job and leg as the workflow that carries them names them (a call is prefixed in the run). */
    exec?: { job_key: string; leg_id: string };
  };
  run: { id: number; number: number; attempt: number; event: string; ref: string; sha: string; workflow_path: string; workflow_name: string; actor: string };
  /** The workflow whose source this job runs; a reusable workflow when the job came out of a call. */
  workflow_path?: string;
  repository: { id: number; full_name: string; owner: string; name: string; clone_url: string; default_branch: string };
  workflow_content: string;
  contexts: Record<string, Json>;
  token: string;
  server_url: string;
  api_url: string;
  results_url: string;
  cache_url: string;
  lease_expires_at: string;
}

async function post(url: string, token: string, body: unknown, signal?: AbortSignal, jobToken?: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(jobToken ? { "x-buhtig-job-token": jobToken } : {}) },
    body: JSON.stringify(body ?? {}),
    signal,
  });
}

/** Clones the run's commit into the job's workspace, with the job token as the git credential. */
async function checkout(assignment: Assignment, workspace: string, signal: AbortSignal): Promise<void> {
  const url = new URL(assignment.repository.clone_url);
  url.username = "x-access-token";
  url.password = assignment.token;
  await mkdir(workspace, { recursive: true });
  const steps: string[][] = [
    ["init", "--quiet"],
    ["remote", "add", "origin", url.toString()],
    ["fetch", "--quiet", "--depth", "1", "origin", assignment.run.sha],
    ["checkout", "--quiet", "--force", "FETCH_HEAD"],
  ];
  for (const args of steps) {
    const res = await collectProcess(["git", ...args], { cwd: workspace, env: gitEnv({}, true), signal });
    if (res.code !== 0) throw new Error(`git ${args[0]} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  }
}

function contextsFrom(assignment: Assignment, workspace: string): Contexts {
  const github = { ...(assignment.contexts.github as Record<string, Json>), workspace };
  return { ...(assignment.contexts as Contexts), github };
}

/** Runs one acquired job to completion and reports it. Never throws: a crash is a failed job. */
async function runAssignment(opts: Options, assignment: Assignment): Promise<void> {
  const started = performance.now();
  const base = `${opts.url}/api/v1/runners/jobs/${assignment.job.id}`;
  const controller = new AbortController();
  const shipper = new LogShipper(`${base}/logs`, opts.token, assignment.token, { onError: (error) => controller.abort(error) });
  const workspace = join(opts.dataDir, "work", String(assignment.run.id), String(assignment.job.id));
  let steps: StepResult[] = [];
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let completion: { conclusion: string; steps?: ReturnType<typeof stepsJson>; outputs?: Record<string, string>; error?: string };
  const masker = new Masker();
  masker.add(assignment.token);
  for (const value of Object.values((assignment.contexts.secrets ?? {}) as Record<string, string>)) masker.add(value);

  const heartbeat = setInterval(async () => {
    try {
      const res = await post(`${base}/lease`, opts.token, {}, AbortSignal.timeout(10_000), assignment.token);
      if (!res.ok) { controller.abort(new Error(`lease rejected: ${res.status}`)); return; }
      const body = (await res.json()) as { cancelled?: boolean };
      if (body.cancelled) controller.abort();
    } catch {
      // A missed heartbeat is not fatal on its own; the lease has slack for it.
    }
  }, HEARTBEAT_MS);

  const log = (line: string, stream: "stdout" | "stderr" = "stdout") => shipper.add(masker.mask(line), stream);
  shipper.start();

  try {
    log(`##[group]buhtig runner: ${assignment.repository.full_name} ${assignment.run.workflow_name} / ${assignment.job.name}`);
    log(`commit ${assignment.run.sha} on ${assignment.run.ref}, attempt ${assignment.job.attempt}`);
    log("##[endgroup]");

    const workflow = await parseWorkflowFile(assignment.workflow_path ?? assignment.run.workflow_path, assignment.workflow_content);
    if (!workflow.model) throw new Error(workflow.errors.map((e) => e.message).join("; ") || "the workflow did not parse");

    const contexts = contextsFrom(assignment, workspace);
    const plan = planWorkflow(workflow.model, contexts);
    const exec = assignment.job.exec ?? { job_key: assignment.job.job_key, leg_id: assignment.job.leg_id };
    const planned = plan.jobs.find((job) => job.id === exec.leg_id) ?? plan.jobs.find((job) => job.key === exec.job_key);
    if (!planned) throw new Error(`${assignment.workflow_path ?? assignment.run.workflow_path} no longer contains ${exec.leg_id}`);
    const timeoutMs = positiveTimeout(planned.job.timeoutMinutes ? Number(evaluateString(planned.job.timeoutMinutes, { contexts: { ...contexts, matrix: planned.matrix } })) : 360);
    const remainingMs = () => timeoutMs - (performance.now() - started);
    if (remainingMs() <= 0) throw new DOMException("Job timeout exceeded", "TimeoutError");
    deadlineTimer = setTimeout(() => controller.abort(new DOMException("Job timeout exceeded", "TimeoutError")), remainingMs());

    await rm(workspace, { recursive: true, force: true });
    await checkout(assignment, workspace, controller.signal);

    const backend = await backendFor({
      choice: opts.backend,
      images: opts.images,
      writableRoot: opts.writableRoot,
      job: planned,
      contexts,
      workspace,
      cacheDir: join(opts.dataDir, "actions-cache"),
      name: `buhtig-${assignment.run.id}-${assignment.job.id}`,
      onLog: log,
    });

    const result = await runJob(planned, {
      workspace,
      contexts,
      workflowEnv: evaluateEnv(workflow.model.env, { contexts }),
      cacheDir: join(opts.dataDir, "actions-cache"),
      registry: Bun.env.BUHTIG_ACTIONS_REGISTRY,
      allow: Bun.env.BUHTIG_ACTIONS_ALLOW?.split(",").map((s) => s.trim()).filter(Boolean),
      env: runtimeEnv(assignment),
      onLog: (line, stream) => log(line, stream),
      signal: controller.signal,
      timeoutMinutes: Math.max(1, remainingMs()) / 60_000,
      backend,
    });
    steps = result.steps;
    completion = { conclusion: result.conclusion, outputs: result.outputs, steps: stepsJson(steps) };
  } catch (err) {
    const error = masker.mask((err as Error).message).slice(0, 4000);
    log(`##[error]${error}`, "stderr");
    completion = { conclusion: controller.signal.aborted && controller.signal.reason?.name === "AbortError" ? "cancelled" : "failure", steps: stepsJson(steps), error };
  }
  if (deadlineTimer) clearTimeout(deadlineTimer);
  try {
    try { await shipper.stop(); } catch (error) {
      completion = { ...completion, conclusion: "failure", error: masker.mask((error as Error).message).slice(0, 4000) };
      console.error(`buhtig runner: ${completion.error}`);
    }
    const response = await post(`${base}/complete`, opts.token, completion, AbortSignal.timeout(10_000), assignment.token);
    if (!response.ok) throw new Error(`completion rejected: ${response.status}`);
  } catch (error) {
    console.error(`buhtig runner: ${(error as Error).message}`);
  } finally {
    clearInterval(heartbeat);
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The artifact and cache services a job's actions look for in the environment. */
function runtimeEnv(assignment: Assignment): Record<string, string> {
  return {
    ACTIONS_RUNTIME_URL: `${assignment.results_url}/`,
    ACTIONS_RUNTIME_TOKEN: assignment.token,
    ACTIONS_RESULTS_URL: `${assignment.results_url}/`,
    ACTIONS_CACHE_URL: assignment.cache_url,
    ACTIONS_CACHE_SERVICE_V2: "true",
    GITHUB_TOKEN: assignment.token,
  };
}

function stepsJson(steps: StepResult[]) {
  return steps.map((step) => ({ id: step.id, name: step.name, outcome: step.outcome, conclusion: step.conclusion, outputs: step.outputs, status: "completed" }));
}

async function acquire(opts: Options): Promise<Assignment | null> {
  const res = await post(`${opts.url}/api/v1/runners/jobs/acquire`, opts.token, {});
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`acquire failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as Assignment;
}

async function register(url: string, registrationToken: string, name: string, labels: string[]): Promise<void> {
  const res = await fetch(`${url}/api/v1/runners/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ registration_token: registrationToken, name, labels }),
  });
  if (!res.ok) throw new Error(`registration failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { id: number; name: string; labels: string[]; token: string };
  console.log(`registered runner #${body.id} "${body.name}" with labels ${body.labels.join(", ")}`);
  console.log(`\nrun it with:\n  buhtig runner --url ${url} --token ${body.token}\n`);
}

function parseImages(values: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = { "ubuntu-latest": "catthehacker/ubuntu:act-22.04" };
  for (const entry of values ?? []) {
    const eq = entry.indexOf("=");
    if (eq > 0) out[entry.slice(0, eq).trim().toLowerCase()] = entry.slice(eq + 1).trim();
  }
  return out;
}

export async function runRunner(argv: string[]): Promise<void> {
  if (argv[0] === "--help" || argv[0] === "-h") {
    console.log(USAGE);
    return;
  }
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: "string" },
      token: { type: "string" },
      "registration-token": { type: "string" },
      name: { type: "string" },
      labels: { type: "string" },
      data: { type: "string" },
      backend: { type: "string" },
      image: { type: "string", multiple: true },
      "writable-root": { type: "boolean" },
      "unsafe-host": { type: "boolean" },
      jobs: { type: "string" },
      once: { type: "boolean" },
    },
  });

  const url = (values.url ?? Bun.env.BUHTIG_URL ?? "").replace(/\/$/, "");
  if (!url) throw new Error("--url is required (or set $BUHTIG_URL)");
  const name = values.name ?? hostname();
  const labels = (values.labels ?? "").split(",").map((l) => l.trim()).filter(Boolean);

  if (values["registration-token"]) return register(url, values["registration-token"], name, labels);

  const token = values.token ?? Bun.env.BUHTIG_RUNNER_TOKEN ?? "";
  if (!token) throw new Error("--token is required (or set $BUHTIG_RUNNER_TOKEN), or register with --registration-token");

  const backend = (values.backend ?? "docker") as BackendChoice;
  if (backend !== "docker" && backend !== "host") throw new Error(`unknown backend ${backend}: use docker or host`);
  if (backend === "host" && !values["unsafe-host"]) {
    throw new Error(
      "the host backend runs a workflow's steps as processes on this machine with no boundary.\n" +
        "Anyone who can push a branch to a repo this server hosts can then run code here.\n" +
        "Use --backend docker, or pass --unsafe-host if this runner is single-tenant and you accept that.",
    );
  }

  const opts: Options = {
    url,
    token,
    dataDir: resolve(values.data ?? Bun.env.BUHTIG_RUNNER_DATA ?? "./buhtig-runner"),
    backend,
    images: parseImages(values.image),
    writableRoot: values["writable-root"] === true,
    jobs: Math.max(1, Number(values.jobs ?? 1) || 1),
    once: values.once === true,
  };
  await mkdir(opts.dataDir, { recursive: true });
  console.log(`buhtig runner "${name}" on ${opts.url} (backend: ${opts.backend}, ${opts.jobs} job(s) at a time)`);

  let stopping = false;
  const shutdown = () => {
    stopping = true;
    console.log("buhtig runner: finishing the current job, then stopping");
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const worker = async () => {
    while (!stopping) {
      let assignment: Assignment | null = null;
      try {
        assignment = await acquire(opts);
      } catch (err) {
        console.error(`buhtig runner: ${(err as Error).message}`);
        await Bun.sleep(5_000);
        continue;
      }
      if (!assignment) {
        if (opts.once) return;
        await Bun.sleep(IDLE_BACKOFF_MS);
        continue;
      }
      console.log(`→ ${assignment.repository.full_name} #${assignment.run.number} ${assignment.job.name}`);
      await runAssignment(opts, assignment);
      if (opts.once) return;
    }
  };
  await Promise.all(Array.from({ length: opts.jobs }, worker));
}
