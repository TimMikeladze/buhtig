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
  return { env: get(root, "env"), defaults: get(root, "defaults"), concurrency: get(root, "concurrency"), jobs };
}
