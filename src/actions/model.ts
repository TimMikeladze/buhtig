/**
 * The execution model, read from the raw parse tree.
 *
 * `convertWorkflowTemplate` exists to serve an editor, so it keeps what a language server needs and
 * drops what only a runner needs: a step's `with`, `shell`, `working-directory` and
 * `timeout-minutes`, and a job's `defaults` and `timeout-minutes` are all validated and then thrown
 * away. So validation and `on:` still come from the template, and everything a step actually needs
 * to run is read here, off the tokens the parser produced — which keeps the expressions as
 * expressions rather than re-parsing YAML behind the schema's back.
 */
import { isMapping, isSequence } from "@actions/workflow-parser";
import type { TemplateToken } from "@actions/workflow-parser/templates/tokens/index";

export interface StepModel {
  /** The step's `id:` if it has one; otherwise a stable positional id. */
  id: string;
  name?: TemplateToken;
  /** The `if:` expression as written. Absent means "run unless the job has already failed". */
  if?: string;
  uses?: TemplateToken;
  run?: TemplateToken;
  shell?: TemplateToken;
  with?: TemplateToken;
  env?: TemplateToken;
  workingDirectory?: TemplateToken;
  continueOnError?: TemplateToken;
  timeoutMinutes?: TemplateToken;
}

export interface JobModel {
  id: string;
  name?: TemplateToken;
  needs: string[];
  if?: string;
  /** A reusable workflow this job calls instead of running steps of its own. */
  uses?: string;
  /** Inputs for the called workflow. */
  with?: TemplateToken;
  /** `secrets: inherit`, or a mapping of the called workflow's secret names to the caller's. */
  secrets?: TemplateToken;
  concurrency?: TemplateToken;
  env?: TemplateToken;
  strategy?: TemplateToken;
  runsOn?: TemplateToken;
  outputs?: TemplateToken;
  defaults?: TemplateToken;
  timeoutMinutes?: TemplateToken;
  container?: TemplateToken;
  services?: TemplateToken;
  steps: StepModel[];
}

export interface WorkflowModel {
  /** The raw `on:`, because the template drops an input's `default` under `workflow_call`. */
  on?: TemplateToken;
  env?: TemplateToken;
  defaults?: TemplateToken;
  concurrency?: TemplateToken;
  jobs: JobModel[];
}

function get(token: TemplateToken | undefined, key: string): TemplateToken | undefined {
  if (!token || !isMapping(token)) return undefined;
  for (let i = 0; i < token.count; i++) {
    const pair = token.get(i);
    const name = (pair.key as { value?: unknown }).value;
    if (typeof name === "string" && name === key) return pair.value;
  }
  return undefined;
}

function scalarString(token: TemplateToken | undefined): string | undefined {
  const value = (token as { value?: unknown } | undefined)?.value;
  return typeof value === "string" ? value : undefined;
}

/** `needs:` takes either one job id or a list of them. */
function needsOf(token: TemplateToken | undefined): string[] {
  if (!token) return [];
  if (isSequence(token)) {
    const out: string[] = [];
    for (let i = 0; i < token.count; i++) {
      const name = scalarString(token.get(i));
      if (name) out.push(name);
    }
    return out;
  }
  const single = scalarString(token);
  return single ? [single] : [];
}

/**
 * An `if:` may be written bare (`if: github.event_name == 'push'`) or wrapped
 * (`if: ${{ … }}`); the parser gives a string token either way, so strip the wrapper here and the
 * evaluator sees one expression in both cases.
 */
function conditionOf(token: TemplateToken | undefined): string | undefined {
  const raw = scalarString(token) ?? (token as { expression?: string } | undefined)?.expression;
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(trimmed);
  return (wrapped ? wrapped[1]! : trimmed).trim();
}

function stepFrom(token: TemplateToken, index: number): StepModel {
  const id = scalarString(get(token, "id")) ?? `__step_${index}`;
  return {
    id,
    name: get(token, "name"),
    if: conditionOf(get(token, "if")),
    uses: get(token, "uses"),
    run: get(token, "run"),
    shell: get(token, "shell"),
    with: get(token, "with"),
    env: get(token, "env"),
    workingDirectory: get(token, "working-directory"),
    continueOnError: get(token, "continue-on-error"),
    timeoutMinutes: get(token, "timeout-minutes"),
  };
}

function jobFrom(id: string, token: TemplateToken): JobModel {
  const stepsToken = get(token, "steps");
  const steps: StepModel[] = [];
  if (stepsToken && isSequence(stepsToken)) {
    for (let i = 0; i < stepsToken.count; i++) steps.push(stepFrom(stepsToken.get(i), i));
  }
  return {
    id,
    name: get(token, "name"),
    needs: needsOf(get(token, "needs")),
    if: conditionOf(get(token, "if")),
    uses: scalarString(get(token, "uses")),
    with: get(token, "with"),
    secrets: get(token, "secrets"),
    concurrency: get(token, "concurrency"),
    env: get(token, "env"),
    strategy: get(token, "strategy"),
    runsOn: get(token, "runs-on"),
    outputs: get(token, "outputs"),
    defaults: get(token, "defaults"),
    timeoutMinutes: get(token, "timeout-minutes"),
    container: get(token, "container"),
    services: get(token, "services"),
    steps,
  };
}

/** Builds the execution model from the workflow's root token. */
export function buildModel(root: TemplateToken): WorkflowModel {
  const jobsToken = get(root, "jobs");
  const jobs: JobModel[] = [];
  if (jobsToken && isMapping(jobsToken)) {
    for (let i = 0; i < jobsToken.count; i++) {
      const pair = jobsToken.get(i);
      const id = scalarString(pair.key);
      if (id) jobs.push(jobFrom(id, pair.value));
    }
  }
  return { on: get(root, "on"), env: get(root, "env"), defaults: get(root, "defaults"), concurrency: get(root, "concurrency"), jobs };
}

/** One declared input of `workflow_call` or `workflow_dispatch`. */
export interface InputSpec {
  type: "string" | "number" | "boolean" | "choice" | "environment";
  required: boolean;
  description?: string;
  default?: string;
  options?: string[];
}

export interface CallSpec {
  inputs: Record<string, InputSpec>;
  /** Declared secrets; `required` ones must be passed (or inherited). */
  secrets: Record<string, { required: boolean; description?: string }>;
  /** Output name → the expression that produces it, as written. */
  outputs: Record<string, string>;
}

function literal(token: TemplateToken | undefined): string | undefined {
  const value = (token as { value?: unknown } | undefined)?.value;
  return value === undefined || value === null ? undefined : String(value);
}

/** The text of a token as written: an expression keeps its `${{ }}` so it can be evaluated later. */
export function expressionText(token: TemplateToken | undefined): string | undefined {
  if (!token) return undefined;
  const expression = (token as { expression?: string }).expression;
  if (typeof expression === "string") return `\${{ ${expression} }}`;
  return literal(token);
}

function stringsOf(token: TemplateToken | undefined): string[] | undefined {
  if (!token || !isSequence(token)) return undefined;
  const out: string[] = [];
  for (let i = 0; i < token.count; i++) {
    const value = literal(token.get(i));
    if (value !== undefined) out.push(value);
  }
  return out;
}

const INPUT_TYPES = ["string", "number", "boolean", "choice", "environment"] as const;

function inputsOf(token: TemplateToken | undefined): Record<string, InputSpec> {
  const out: Record<string, InputSpec> = {};
  if (!token || !isMapping(token)) return out;
  for (let i = 0; i < token.count; i++) {
    const pair = token.get(i);
    const name = literal(pair.key);
    if (!name) continue;
    const raw = literal(get(pair.value, "type")) ?? "string";
    out[name] = {
      type: (INPUT_TYPES as readonly string[]).includes(raw) ? (raw as InputSpec["type"]) : "string",
      required: literal(get(pair.value, "required")) === "true",
      description: literal(get(pair.value, "description")),
      default: literal(get(pair.value, "default")),
      options: stringsOf(get(pair.value, "options")),
    };
  }
  return out;
}

function eventToken(model: WorkflowModel, name: string): TemplateToken | undefined {
  const on = model.on;
  if (!on) return undefined;
  // `on: workflow_dispatch` and `on: [push, workflow_dispatch]` declare the event with no config.
  if (isSequence(on) || !isMapping(on)) return undefined;
  return get(on, name);
}

/** True when the workflow declares the event at all, however it is written. */
export function declaresEvent(model: WorkflowModel, name: string): boolean {
  const on = model.on;
  if (!on) return false;
  if (literal(on) === name) return true;
  if (isSequence(on)) return (stringsOf(on) ?? []).includes(name);
  if (!isMapping(on)) return false;
  for (let i = 0; i < on.count; i++) if (literal(on.get(i).key) === name) return true;
  return false;
}

/** What `on.workflow_call` declares: what a caller must pass and what it gets back. */
export function callSpec(model: WorkflowModel): CallSpec | null {
  if (!declaresEvent(model, "workflow_call")) return null;
  const token = eventToken(model, "workflow_call");
  const secrets: CallSpec["secrets"] = {};
  const secretsToken = get(token, "secrets");
  if (secretsToken && isMapping(secretsToken)) {
    for (let i = 0; i < secretsToken.count; i++) {
      const pair = secretsToken.get(i);
      const name = literal(pair.key);
      if (name) secrets[name] = { required: literal(get(pair.value, "required")) === "true", description: literal(get(pair.value, "description")) };
    }
  }
  const outputs: Record<string, string> = {};
  const outputsToken = get(token, "outputs");
  if (outputsToken && isMapping(outputsToken)) {
    for (let i = 0; i < outputsToken.count; i++) {
      const pair = outputsToken.get(i);
      const name = literal(pair.key);
      const value = expressionText(get(pair.value, "value"));
      if (name && value !== undefined) outputs[name] = value;
    }
  }
  return { inputs: inputsOf(get(token, "inputs")), secrets, outputs };
}

/** What `on.workflow_dispatch` declares, for the form that starts one by hand. */
export function dispatchInputs(model: WorkflowModel): Record<string, InputSpec> | null {
  if (!declaresEvent(model, "workflow_dispatch")) return null;
  return inputsOf(get(eventToken(model, "workflow_dispatch"), "inputs"));
}
