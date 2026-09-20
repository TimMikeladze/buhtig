/**
 * Running a planned job: steps, the runtime files a step writes back through (`$GITHUB_OUTPUT`,
 * `$GITHUB_ENV`, `$GITHUB_PATH`, `$GITHUB_STEP_SUMMARY`), the `::workflow command::` protocol on
 * stdout, and secret masking on the way out.
 *
 * This is the host backend: steps run as processes on this machine. It is the right thing for a
 * single-tenant runner and for `buhtig actions run`, and the wrong thing for untrusted workflows —
 * see the container backend in `docs/actions-spec.md`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { type ActionDefinition, type CompositeStep, ActionError, nodeRuntime, resolveAction } from "./actions.ts";
import { type Contexts, type Json, type RunStatus, evaluateCondition, evaluateEnv, evaluateExpression, evaluateString, evaluateToken } from "./expr.ts";
import type { StepModel } from "./model.ts";
import type { PlannedJob } from "./plan.ts";

export type Conclusion = "success" | "failure" | "cancelled" | "skipped";

export interface StepResult {
  id: string;
  name: string;
  /** What actually happened, before `continue-on-error` is applied. */
  outcome: Conclusion;
  /** What the job sees: `success` when a failed step was allowed to fail. */
  conclusion: Conclusion;
  outputs: Record<string, string>;
}

export interface JobResult {
  conclusion: Conclusion;
  steps: StepResult[];
  outputs: Record<string, string>;
}

export interface JobRunOptions {
  /** The checkout the job runs in. Created if missing. */
  workspace: string;
  /** Contexts available to the job: `github`, `vars`, `secrets`, `needs`, `inputs`. */
  contexts: Contexts;
  /** Extra process environment for every step, under the workflow's own `env`. */
  env?: Record<string, string>;
  /** Workflow-level `env:`, already evaluated. */
  workflowEnv?: Record<string, string>;
  /** Where fetched actions are cached. */
  cacheDir: string;
  registry?: string;
  allow?: string[];
  /** One line of log output, already masked. `stream` is the step's stdout or stderr. */
  onLog?: (line: string, stream: "stdout" | "stderr") => void;
  /** Overrides the default shell (`bash`, falling back to `sh`). */
  defaultShell?: string;
  /** Job timeout in minutes. Default 360, as on GitHub. */
  timeoutMinutes?: number;
}

/** Replaces every registered secret in a line with `***`, longest first so overlaps are covered. */
export class Masker {
  private values: string[] = [];

  add(value: string): void {
    const trimmed = value.trim();
    // A one-character secret would turn every log into asterisks; GitHub ignores those too.
    if (trimmed.length < 2) return;
    if (!this.values.includes(trimmed)) {
      this.values.push(trimmed);
      this.values.sort((a, b) => b.length - a.length);
    }
  }

  mask(line: string): string {
    let out = line;
    for (const value of this.values) out = out.split(value).join("***");
    return out;
  }
}

const COMMAND = /^::([A-Za-z-]+)(?:\s+(.*?))?::(.*)$/;

/** Parses `::name key=value,key=value::message`, undoing the escaping the toolkit applies. */
export function parseWorkflowCommand(line: string): { name: string; props: Record<string, string>; message: string } | null {
  const match = COMMAND.exec(line.trim());
  if (!match) return null;
  const props: Record<string, string> = {};
  for (const pair of (match[2] ?? "").split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    props[pair.slice(0, eq).trim()] = unescapeProperty(pair.slice(eq + 1));
  }
  return { name: match[1]!.toLowerCase(), props, message: unescapeData(match[3] ?? "") };
}

function unescapeData(value: string): string {
  return value.replace(/%0D/g, "\r").replace(/%0A/g, "\n").replace(/%25/g, "%");
}

function unescapeProperty(value: string): string {
  return unescapeData(value).replace(/%3A/g, ":").replace(/%2C/g, ",");
}

/**
 * Parses a runtime file (`$GITHUB_OUTPUT` and friends). Lines are `key=value`, or a heredoc
 * `key<<EOF` … `EOF` for values that span lines.
 */
export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const heredoc = /^([^=<]+)<<(.+)$/.exec(line);
    if (heredoc) {
      const key = heredoc[1]!.trim();
      const delimiter = heredoc[2]!.trim();
      const body: string[] = [];
      while (++i < lines.length && lines[i] !== delimiter) body.push(lines[i]!);
      out[key] = body.join("\n");
      continue;
    }
    const eq = line.indexOf("=");
    if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

interface ShellSpec {
  command: string[];
  extension: string;
}

/** Maps a `shell:` to the command that runs a script file, with `{0}` standing for the file. */
export function shellSpec(shell: string): ShellSpec {
  switch (shell) {
    case "bash":
      return { command: ["bash", "--noprofile", "--norc", "-eo", "pipefail", "{0}"], extension: "sh" };
    case "sh":
      return { command: ["sh", "-e", "{0}"], extension: "sh" };
    case "python":
      return { command: ["python3", "{0}"], extension: "py" };
    case "node":
      return { command: ["node", "{0}"], extension: "js" };
    case "pwsh":
      return { command: ["pwsh", "-command", ". '{0}'"], extension: "ps1" };
    case "powershell":
      return { command: ["powershell", "-command", ". '{0}'"], extension: "ps1" };
    case "cmd":
      return { command: ["cmd", "/D", "/E:ON", "/C", "{0}"], extension: "cmd" };
    default: {
      // A custom shell is "<command> <args with {0}>"; without a {0} the file is appended.
      const parts = shell.split(" ").filter(Boolean);
      return { command: parts.some((p) => p.includes("{0}")) ? parts : [...parts, "{0}"], extension: "sh" };
    }
  }
}

interface StepContext {
  outputs: Record<string, string>;
  outcome: Conclusion;
  conclusion: Conclusion;
}

interface Runtime {
  opts: JobRunOptions;
  masker: Masker;
  /** Accumulates `$GITHUB_ENV` writes; every later step sees them. */
  env: Record<string, string>;
  /** Accumulates `$GITHUB_PATH` writes, prepended to PATH. */
  path: string[];
  steps: Record<string, StepContext>;
  tempDir: string;
  status: RunStatus;
  /** JS-action `post:` scripts, run in reverse order when the job ends. */
  posts: { action: ActionDefinition; script: string; env: Record<string, string>; id: string; state: Record<string, string> }[];
}

function runnerContext(tempDir: string): Json {
  const os = platform() === "darwin" ? "macOS" : platform() === "win32" ? "Windows" : "Linux";
  return { os, arch: arch() === "x64" ? "X64" : arch() === "arm64" ? "ARM64" : arch(), name: "buhtig", temp: tempDir, tool_cache: join(tempDir, "tool-cache"), debug: "0" };
}

function contextsFor(rt: Runtime, planned: PlannedJob, extra: Contexts = {}): Contexts {
  return {
    ...rt.opts.contexts,
    env: { ...rt.opts.workflowEnv, ...rt.env },
    matrix: Object.keys(planned.matrix).length > 0 ? planned.matrix : null,
    steps: stepsContext(rt.steps),
    job: { status: rt.status, container: null, services: null },
    runner: runnerContext(rt.tempDir),
    strategy: { "fail-fast": planned.failFast, "job-index": 0, "job-total": 1, "max-parallel": planned.maxParallel ?? 1 },
    ...extra,
  };
}

/** One `run:` or `uses:` step, from either a workflow or a composite action. */
interface NormalStep {
  id: string;
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  shell?: string;
  with: Record<string, string>;
  env: Record<string, string>;
  workingDirectory?: string;
  continueOnError: boolean;
  timeoutMinutes?: number;
}

function evaluateStep(step: StepModel, contexts: Contexts, status: RunStatus): NormalStep | null {
  const opts = { contexts, status };
  if (!step.run && !step.uses) return null;
  return {
    id: step.id,
    name: step.name ? evaluateString(step.name, opts) : undefined,
    if: step.if,
    run: step.run ? evaluateString(step.run, opts) : undefined,
    uses: step.uses ? evaluateString(step.uses, opts) : undefined,
    shell: step.shell ? evaluateString(step.shell, opts) : undefined,
    with: evaluateEnv(step.with, opts),
    env: evaluateEnv(step.env, opts),
    workingDirectory: step.workingDirectory ? evaluateString(step.workingDirectory, opts) : undefined,
    continueOnError: truthy(step.continueOnError, opts),
    timeoutMinutes: step.timeoutMinutes ? Number(evaluateString(step.timeoutMinutes, opts)) : undefined,
  };
}

/** What the logs call a step when it has no `name:`, the way GitHub labels it. */
function displayName(step: NormalStep): string {
  if (step.name) return step.name;
  if (step.uses) return `Run ${step.uses}`;
  const firstLine = (step.run ?? "").split("\n").find((line) => line.trim().length > 0) ?? "";
  return `Run ${firstLine.trim()}`.trimEnd();
}

/**
 * An `if:` that never asks about status carries an implicit `success() &&`, so a step with a plain
 * condition still skips once something has failed. One that does ask (`always()`, `failure()`)
 * means exactly what it says.
 */
const STATUS_CALL = /\b(success|failure|cancelled|always)\s*\(/;

function stepShouldRun(step: NormalStep, failed: boolean, opts: { contexts: Contexts; status: RunStatus; workspace?: string }): boolean {
  if (!step.if) return !failed;
  if (failed && !STATUS_CALL.test(step.if)) return false;
  return evaluateCondition(step.if, opts);
}

function truthy(token: StepModel["continueOnError"], opts: { contexts: Contexts; status: RunStatus }): boolean {
  if (!token) return false;
  return evaluateString(token, opts) === "true";
}

function compositeToNormal(step: CompositeStep, index: number, contexts: Contexts, status: RunStatus): NormalStep {
  const interpolate = (text: string | undefined): string | undefined => (text === undefined ? undefined : interpolateString(text, contexts, status));
  return {
    id: step.id ?? `__composite_${index}`,
    name: interpolate(step.name),
    if: step.if,
    run: interpolate(step.run),
    uses: interpolate(step.uses),
    shell: step.shell,
    with: Object.fromEntries(Object.entries(step.with ?? {}).map(([k, v]) => [k, interpolate(String(v)) ?? ""])),
    env: Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, interpolate(String(v)) ?? ""])),
    workingDirectory: interpolate(step["working-directory"]),
    continueOnError: step["continue-on-error"] === true,
  };
}

/**
 * `action.yml` is plain YAML, not a parsed workflow, so its `${{ }}` are still text. This does the
 * substitution the workflow parser would otherwise have folded into a `format()`.
 */
export function interpolateString(text: string, contexts: Contexts, status: RunStatus): string {
  if (!text.includes("${{")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("${{", i);
    if (open === -1) {
      out += text.slice(i);
      break;
    }
    const close = text.indexOf("}}", open);
    if (close === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, open);
    const value = evaluateExpression(text.slice(open + 3, close), { contexts, status });
    out += value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    i = close + 2;
  }
  return out;
}

function inputEnv(inputs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(inputs)) out[`INPUT_${key.replace(/ /g, "_").toUpperCase()}`] = value;
  return out;
}

async function runProcess(
  rt: Runtime,
  command: string[],
  options: { cwd: string; env: Record<string, string>; timeoutMinutes?: number },
): Promise<{ code: number; outputs: Record<string, string> }> {
  const files = {
    GITHUB_OUTPUT: join(rt.tempDir, `output-${crypto.randomUUID()}`),
    GITHUB_ENV: join(rt.tempDir, `env-${crypto.randomUUID()}`),
    GITHUB_PATH: join(rt.tempDir, `path-${crypto.randomUUID()}`),
    GITHUB_STATE: join(rt.tempDir, `state-${crypto.randomUUID()}`),
    GITHUB_STEP_SUMMARY: join(rt.tempDir, `summary-${crypto.randomUUID()}`),
  };
  for (const file of Object.values(files)) await writeFile(file, "");

  const pathPrefix = rt.path.length > 0 ? `${rt.path.join(":")}:` : "";
  const proc = Bun.spawn(command, {
    cwd: options.cwd,
    env: { ...options.env, ...files, PATH: `${pathPrefix}${options.env.PATH ?? process.env.PATH ?? ""}` },
    stdout: "pipe",
    stderr: "pipe",
  });

  const timeoutMs = (options.timeoutMinutes ?? rt.opts.timeoutMinutes ?? 360) * 60_000;
  const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
  const outputs: Record<string, string> = {};
  const pump = async (stream: ReadableStream<Uint8Array>, which: "stdout" | "stderr") => {
    for await (const line of readLines(stream)) {
      const command = parseWorkflowCommand(line);
      if (command) {
        if (handleCommand(rt, command, outputs)) continue;
      }
      rt.opts.onLog?.(rt.masker.mask(line), which);
    }
  };
  await Promise.all([pump(proc.stdout, "stdout"), pump(proc.stderr, "stderr")]);
  const code = await proc.exited;
  clearTimeout(timer);

  Object.assign(outputs, parseEnvFile(await Bun.file(files.GITHUB_OUTPUT).text()));
  Object.assign(rt.env, parseEnvFile(await Bun.file(files.GITHUB_ENV).text()));
  const extraPath = (await Bun.file(files.GITHUB_PATH).text()).split("\n").map((l) => l.trim()).filter(Boolean);
  rt.path.unshift(...extraPath);
  return { code, outputs };
}

/** Handles a workflow command. Returns true when the line should not also be logged. */
function handleCommand(rt: Runtime, command: { name: string; props: Record<string, string>; message: string }, outputs: Record<string, string>): boolean {
  switch (command.name) {
    case "add-mask":
      rt.masker.add(command.message);
      return true;
    case "set-output":
      if (command.props.name) outputs[command.props.name] = command.message;
      return true;
    case "save-state":
    case "add-matcher":
    case "remove-matcher":
    case "echo":
      return true;
    case "add-path":
      rt.path.unshift(command.message);
      return true;
    case "set-env":
      if (command.props.name) rt.env[command.props.name] = command.message;
      return true;
    case "group":
      rt.opts.onLog?.(rt.masker.mask(`##[group]${command.message}`), "stdout");
      return true;
    case "endgroup":
      rt.opts.onLog?.("##[endgroup]", "stdout");
      return true;
    case "error":
    case "warning":
    case "notice":
    case "debug":
      rt.opts.onLog?.(rt.masker.mask(`##[${command.name}]${command.message}`), command.name === "error" ? "stderr" : "stdout");
      return true;
    default:
      return false;
  }
}

async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      yield buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  if (buffer.length > 0) yield buffer;
}

async function runShellStep(rt: Runtime, step: NormalStep, env: Record<string, string>): Promise<{ code: number; outputs: Record<string, string> }> {
  const shell = step.shell ?? rt.opts.defaultShell ?? (Bun.which("bash") ? "bash" : "sh");
  const spec = shellSpec(shell);
  const script = join(rt.tempDir, `${crypto.randomUUID()}.${spec.extension}`);
  await writeFile(script, step.run ?? "");
  const command = spec.command.map((part) => part.replace("{0}", script));
  const cwd = step.workingDirectory ? join(rt.opts.workspace, step.workingDirectory) : rt.opts.workspace;
  return runProcess(rt, command, { cwd, env, timeoutMinutes: step.timeoutMinutes });
}

async function runActionStep(rt: Runtime, planned: PlannedJob, step: NormalStep, env: Record<string, string>): Promise<{ code: number; outputs: Record<string, string> }> {
  const action = await resolveAction(step.uses!, {
    workspace: rt.opts.workspace,
    cacheDir: rt.opts.cacheDir,
    registry: rt.opts.registry,
    allow: rt.opts.allow,
  });

  // Defaults from action.yml fill in whatever `with:` did not set.
  const inputs: Record<string, string> = {};
  for (const [name, definition] of Object.entries(action.inputs)) {
    if (definition?.default !== undefined) inputs[name] = String(definition.default);
  }
  Object.assign(inputs, step.with);
  for (const [name, definition] of Object.entries(action.inputs)) {
    if (definition?.required && !inputs[name]) throw new ActionError(`${step.uses}: input "${name}" is required`);
  }

  if (action.runs.using === "composite") {
    return runCompositeAction(rt, planned, step, action, inputs, env);
  }
  if (!nodeRuntime(action.runs.using)) {
    throw new ActionError(`${step.uses}: \`runs.using: ${action.runs.using}\` is not supported by the host backend`);
  }
  const stepEnv = { ...env, ...inputEnv(inputs) };
  if (action.runs.pre) {
    await runProcess(rt, ["node", join(action.dir, action.runs.pre)], { cwd: rt.opts.workspace, env: stepEnv });
  }
  if (action.runs.post) rt.posts.push({ action, script: action.runs.post, env: stepEnv, id: step.id, state: {} });
  return runProcess(rt, ["node", join(action.dir, action.runs.main ?? "index.js")], { cwd: rt.opts.workspace, env: stepEnv, timeoutMinutes: step.timeoutMinutes });
}

async function runCompositeAction(
  rt: Runtime,
  planned: PlannedJob,
  parent: NormalStep,
  action: ActionDefinition,
  inputs: Record<string, string>,
  env: Record<string, string>,
): Promise<{ code: number; outputs: Record<string, string> }> {
  // A composite action has its own `steps` and `inputs` contexts; its steps do not see the job's.
  const inner: Record<string, StepContext> = {};
  const innerRt: Runtime = { ...rt, steps: inner };
  let failed = false;

  for (const [index, raw] of (action.runs.steps ?? []).entries()) {
    const contexts = { ...contextsFor(innerRt, planned), inputs, steps: stepsContext(inner) };
    const step = compositeToNormal(raw, index, contexts, failed ? "failure" : "success");
    if (step.if && !evaluateCondition(step.if, { contexts, status: failed ? "failure" : "success" })) {
      inner[step.id] = { outputs: {}, outcome: "skipped", conclusion: "skipped" };
      continue;
    }
    if (failed) {
      inner[step.id] = { outputs: {}, outcome: "skipped", conclusion: "skipped" };
      continue;
    }
    const stepEnv = { ...env, ...step.env, ...inputEnv(inputs) };
    const result = step.uses
      ? await runActionStep(innerRt, planned, step, stepEnv)
      : await runShellStep(innerRt, { ...step, shell: step.shell ?? "bash" }, stepEnv);
    const outcome: Conclusion = result.code === 0 ? "success" : "failure";
    inner[step.id] = { outputs: result.outputs, outcome, conclusion: step.continueOnError && outcome === "failure" ? "success" : outcome };
    if (outcome === "failure" && !step.continueOnError) failed = true;
  }

  const outputs: Record<string, string> = {};
  const contexts = { ...contextsFor(innerRt, planned), inputs, steps: stepsContext(inner) };
  for (const [name, definition] of Object.entries(action.outputs)) {
    if (definition?.value !== undefined) outputs[name] = interpolateString(String(definition.value), contexts, failed ? "failure" : "success");
  }
  void parent;
  return { code: failed ? 1 : 0, outputs };
}

function stepsContext(steps: Record<string, StepContext>): Json {
  const out: Record<string, Json> = {};
  for (const [id, step] of Object.entries(steps)) out[id] = { outputs: step.outputs, outcome: step.outcome, conclusion: step.conclusion };
  return out;
}

/**
 * The environment every step gets before the workflow's own `env:` — the `GITHUB_*` and `RUNNER_*`
 * variables the toolkit reads. An action that cannot find `RUNNER_TOOL_CACHE` or `GITHUB_ENV` fails
 * before it does anything, so this is what makes real actions work rather than only `run:` steps.
 */
function standardEnv(rt: Runtime, planned: PlannedJob, eventPath: string): Record<string, string> {
  const github = (rt.opts.contexts.github ?? {}) as Record<string, Json>;
  const runner = runnerContext(rt.tempDir) as Record<string, Json>;
  const str = (value: Json | undefined): string => (value === undefined || value === null ? "" : String(value));
  const toolCache = str(runner.tool_cache);
  return {
    CI: "true",
    GITHUB_ACTIONS: "true",
    GITHUB_WORKSPACE: rt.opts.workspace,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_EVENT_NAME: str(github.event_name),
    GITHUB_REPOSITORY: str(github.repository),
    GITHUB_REPOSITORY_OWNER: str(github.repository_owner),
    GITHUB_REF: str(github.ref),
    GITHUB_REF_NAME: str(github.ref_name),
    GITHUB_REF_TYPE: str(github.ref_type),
    GITHUB_SHA: str(github.sha),
    GITHUB_ACTOR: str(github.actor),
    GITHUB_TRIGGERING_ACTOR: str(github.triggering_actor),
    GITHUB_RUN_ID: str(github.run_id),
    GITHUB_RUN_NUMBER: str(github.run_number),
    GITHUB_RUN_ATTEMPT: str(github.run_attempt),
    GITHUB_SERVER_URL: str(github.server_url),
    GITHUB_API_URL: str(github.api_url),
    GITHUB_TOKEN: str(github.token),
    GITHUB_JOB: planned.key,
    GITHUB_WORKFLOW: str(github.workflow),
    RUNNER_NAME: str(runner.name),
    RUNNER_OS: str(runner.os),
    RUNNER_ARCH: str(runner.arch),
    RUNNER_TEMP: rt.tempDir,
    RUNNER_TOOL_CACHE: toolCache,
    RUNNER_WORKSPACE: rt.opts.workspace,
  };
}

/** `defaults: { run: { shell, working-directory } }` on the job, applied to every step that is silent about them. */
function jobDefaults(planned: PlannedJob, contexts: Contexts): { shell?: string; workingDirectory?: string } {
  const defaults = evaluateEnvLike(planned.job.defaults, contexts);
  const run = (defaults?.run ?? null) as Record<string, Json> | null;
  return {
    shell: typeof run?.shell === "string" ? run.shell : undefined,
    workingDirectory: typeof run?.["working-directory"] === "string" ? (run["working-directory"] as string) : undefined,
  };
}

function evaluateEnvLike(token: StepModel["env"], contexts: Contexts): Record<string, Json> | null {
  if (!token) return null;
  const value = evaluateToken(token, { contexts });
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, Json>) : null;
}

/** Runs one planned job to completion and returns its conclusion, step results and outputs. */
export async function runJob(planned: PlannedJob, opts: JobRunOptions): Promise<JobResult> {
  const tempDir = await mkdtemp(join(tmpdir(), "buhtig-job-"));
  await mkdir(opts.workspace, { recursive: true });
  const masker = new Masker();
  for (const value of Object.values((opts.contexts.secrets ?? {}) as Record<string, string>)) masker.add(String(value));

  const rt: Runtime = { opts, masker, env: {}, path: [], steps: {}, tempDir, status: "success", posts: [] };
  const results: StepResult[] = [];
  let failed = false;

  try {
    // The toolkit reads the event payload off disk, and `runner.tool_cache` must exist to be used.
    const eventPath = join(tempDir, "event.json");
    await writeFile(eventPath, JSON.stringify(((opts.contexts.github ?? {}) as Record<string, Json>).event ?? {}));
    await mkdir(join(tempDir, "tool-cache"), { recursive: true });

    const jobEnvContexts = contextsFor(rt, planned);
    const jobEnv = evaluateEnv(planned.job.env, { contexts: jobEnvContexts });
    const defaults = jobDefaults(planned, jobEnvContexts);

    for (const templateStep of planned.job.steps) {
      rt.status = failed ? "failure" : "success";
      const contexts = contextsFor(rt, planned);
      const step = evaluateStep(templateStep, contexts, rt.status);
      if (!step) continue;

      if (!step.shell) step.shell = defaults.shell;
      if (!step.workingDirectory) step.workingDirectory = defaults.workingDirectory;
      const shouldRun = stepShouldRun(step, failed, { contexts, status: rt.status, workspace: opts.workspace });
      if (!shouldRun) {
        rt.steps[step.id] = { outputs: {}, outcome: "skipped", conclusion: "skipped" };
        results.push({ id: step.id, name: displayName(step), outcome: "skipped", conclusion: "skipped", outputs: {} });
        continue;
      }

      const env = {
        ...(process.env as Record<string, string>),
        ...standardEnv(rt, planned, eventPath),
        ...opts.env,
        ...opts.workflowEnv,
        ...jobEnv,
        ...rt.env,
        ...step.env,
      };

      let outcome: Conclusion = "success";
      let outputs: Record<string, string> = {};
      try {
        const result = step.uses ? await runActionStep(rt, planned, step, env) : await runShellStep(rt, step, env);
        outputs = result.outputs;
        outcome = result.code === 0 ? "success" : "failure";
      } catch (err) {
        opts.onLog?.(masker.mask(`##[error]${(err as Error).message}`), "stderr");
        outcome = "failure";
      }
      const conclusion: Conclusion = outcome === "failure" && step.continueOnError ? "success" : outcome;
      rt.steps[step.id] = { outputs, outcome, conclusion };
      results.push({ id: step.id, name: displayName(step), outcome, conclusion, outputs });
      if (outcome === "failure" && !step.continueOnError) failed = true;
    }

    for (const post of [...rt.posts].reverse()) {
      await runProcess(rt, ["node", join(post.action.dir, post.script)], { cwd: opts.workspace, env: post.env }).catch(() => undefined);
    }

    const outputs: Record<string, string> = {};
    const finalContexts = contextsFor(rt, planned);
    const outputToken = planned.job.outputs;
    if (outputToken) {
      for (const [name, value] of Object.entries(evaluateEnv(outputToken, { contexts: finalContexts, status: failed ? "failure" : "success" }))) outputs[name] = value;
    }
    return { conclusion: failed ? "failure" : "success", steps: results, outputs };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
