/**
 * Reusable workflows: a job that is `uses: ./.github/workflows/other.yml` instead of steps.
 *
 * Expansion happens once, on the server, when the run is recorded. The called workflow is parsed
 * and planned right there, and its jobs become ordinary rows of the calling run — named
 * `caller / job`, carrying the source they came from. A runner therefore never resolves a call: it
 * gets a leaf workflow and the leg to run, exactly as it does for an ordinary job. Nesting is
 * flattened the same way, up to GitHub's four levels.
 *
 * What a called workflow sees is only what it was passed: `inputs` from `with:`, and the secrets
 * named in `secrets:` (or the caller's own, with `secrets: inherit`). That is the whole point of
 * the feature's security model, so it is enforced here and again when the job is handed out.
 */
import { isMapping } from "@actions/workflow-parser";
import { callSpec, expressionText, type InputSpec, type JobModel, type WorkflowModel } from "./model.ts";
import { MAX_WORKFLOW_JOBS, planWorkflow, type PlannedJob } from "./plan.ts";
import { evaluateEnv, evaluateExpression, evaluateString, evaluateToken, type Contexts, type Json } from "./expr.ts";
import { MAX_WORKFLOW_METADATA_BYTES, parseWorkflowFile } from "./workflows.ts";

/** GitHub allows four levels of nesting; the fifth is an error, not a silent stop. */
export const MAX_CALL_DEPTH = 4;

/** `null`: every secret the repo has (an ordinary job). `"inherit"`: the caller's own set. */
export type SecretsSpec = null | "inherit" | Record<string, string>;

export interface ExpandedJob {
  /** Unique key within the run: `deploy` or `deploy / build`. */
  key: string;
  /** Unique leg within the run, matrix included. */
  legId: string;
  name: string;
  matrix: Record<string, Json>;
  /** Keys (or group keys) this job waits for. */
  needs: string[];
  labels: string[];
  if?: string;
  /** The calling job's key, when this row came out of a reusable workflow. */
  parentKey?: string;
  /** The workflow this job's steps actually live in; absent means the run's own workflow. */
  workflowContent?: string;
  workflowPath?: string;
  /** The job and leg to run inside that workflow. */
  execJobKey: string;
  execLegId: string;
  inputs: Record<string, Json>;
  secrets: SecretsSpec;
  /** `on.workflow_call.outputs` of the workflow this row came from, for the group's own outputs. */
  callOutputs?: Record<string, string>;
  concurrency?: { group: string; cancelInProgress: boolean };
}

export interface ExpansionResult {
  jobs: ExpandedJob[];
  errors: string[];
}

/** Turns a `uses:` into the workflow it names. Local paths and `owner/repo/path@ref` both arrive here. */
export type WorkflowResolver = (uses: string) => Promise<{ path: string; content: string }>;

const SECRET_REF = /^\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;

/** `concurrency:` as either a bare group or `{ group, cancel-in-progress }`. */
export function concurrencyOf(token: JobModel["concurrency"], contexts: Contexts): { group: string; cancelInProgress: boolean } | undefined {
  if (!token) return undefined;
  const value = evaluateToken(token, { contexts });
  if (value === null) return undefined;
  if (typeof value === "string") return value ? { group: value, cancelInProgress: false } : undefined;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, Json>;
  const group = record.group === undefined || record.group === null ? "" : String(record.group);
  return group ? { group, cancelInProgress: record["cancel-in-progress"] === true || record["cancel-in-progress"] === "true" } : undefined;
}

/** Coerces and checks one input against what the called workflow declared. */
function coerceInput(name: string, spec: InputSpec, raw: Json | undefined, errors: string[]): Json | undefined {
  const value = raw === undefined || raw === null ? (spec.default === undefined ? undefined : spec.default) : raw;
  if (value === undefined) {
    if (spec.required) errors.push(`input "${name}" is required`);
    return undefined;
  }
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  switch (spec.type) {
    case "number": {
      const number = Number(text);
      if (Number.isNaN(number)) {
        errors.push(`input "${name}" must be a number, got ${JSON.stringify(text)}`);
        return undefined;
      }
      return number;
    }
    case "boolean":
      return text === "true";
    case "choice":
      if (spec.options && !spec.options.includes(text)) {
        errors.push(`input "${name}" must be one of ${spec.options.join(", ")}, got ${JSON.stringify(text)}`);
        return undefined;
      }
      return text;
    default:
      return text;
  }
}

/**
 * Validates the caller's `with:` against the called workflow's declared inputs, filling defaults.
 * An input the workflow does not declare is an error, as on GitHub.
 */
export function resolveInputs(declared: Record<string, InputSpec>, passed: Record<string, Json>, errors: string[]): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [name, value] of Object.entries(passed)) {
    if (!(name in declared)) errors.push(`input "${name}" is not declared by the called workflow`);
  }
  for (const [name, spec] of Object.entries(declared)) {
    const value = coerceInput(name, spec, passed[name], errors);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/**
 * What the called workflow's secrets resolve to, composed with what the caller itself was given.
 * A nested `inherit` inherits the caller's set, not the repo's, which is what keeps a chain of
 * calls from widening access at each step.
 */
export function composeSecrets(outer: SecretsSpec, inner: SecretsSpec): SecretsSpec {
  if (inner === "inherit") return outer;
  if (inner === null) return null;
  if (outer === null || outer === "inherit") return inner;
  const out: Record<string, string> = {};
  for (const [name, source] of Object.entries(inner)) {
    const mapped = outer[source];
    if (mapped !== undefined) out[name] = mapped;
  }
  return out;
}

/** Reads a job's `secrets:` — `inherit`, a mapping of `${{ secrets.X }}`, or nothing at all. */
function secretsOf(job: JobModel, contexts: Contexts, errors: string[]): SecretsSpec {
  if (!job.secrets) return {};
  const asString = evaluateString(job.secrets, { contexts });
  if (asString === "inherit") return "inherit";
  const mapping = evaluateEnvRaw(job.secrets);
  if (!mapping) {
    errors.push(`job "${job.id}": \`secrets:\` must be \`inherit\` or a mapping`);
    return {};
  }
  const out: Record<string, string> = {};
  for (const [name, text] of Object.entries(mapping)) {
    const match = SECRET_REF.exec(text.trim());
    if (!match) {
      errors.push(`job "${job.id}": secret "${name}" must be passed as \${{ secrets.NAME }}, so no secret value is ever written to the queue`);
      continue;
    }
    out[name] = match[1]!;
  }
  return out;
}

/**
 * A `secrets:` mapping is read *without* evaluating it: the point is to learn which secret each
 * entry names, never to put its value in a row.
 */
function evaluateEnvRaw(token: JobModel["secrets"]): Record<string, string> | null {
  if (!token || !isMapping(token)) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < token.count; i++) {
    const pair = token.get(i);
    const name = (pair.key as { value?: unknown })?.value;
    const text = expressionText(pair.value);
    if (typeof name === "string" && text !== undefined) out[name] = text;
  }
  return out;
}

interface Frame {
  content: string;
  contentBytes: number;
  path: string;
  model: WorkflowModel;
  contexts: Contexts;
  /** Prefix for every key this frame produces: `""` at the top, `deploy / ` inside a call. */
  prefix: string;
  /** Needs an entry job of this frame inherits from the calling job. */
  inheritedNeeds: string[];
  /** The top-level job key this frame hangs off, so a `needs` on the caller waits for all of it. */
  parentKey?: string;
  inputs: Record<string, Json>;
  secrets: SecretsSpec;
  /** `if:` from the calling job, applied to this frame's entry jobs. */
  callerIf?: string;
  callOutputs?: Record<string, string>;
  depth: number;
}

/** `a && b`, left as-is when only one side exists. */
function bothConditions(outer: string | undefined, inner: string | undefined): string | undefined {
  if (!outer) return inner;
  if (!inner) return outer;
  return `(${outer}) && (${inner})`;
}

/**
 * Expands one workflow into the flat list of jobs a queue can hold, following `uses:` as it goes.
 * `resolve` is injected because finding a workflow is the server's business (a commit, or another
 * repo) and not this module's.
 */
export async function expandWorkflow(
  root: { content: string; path: string; model: WorkflowModel; contexts: Contexts },
  resolve: WorkflowResolver,
): Promise<ExpansionResult> {
  const errors: string[] = [];
  const jobs: ExpandedJob[] = [];
  let resolvedBytes = Buffer.byteLength(root.content);
  let expandedBytes = resolvedBytes;
  if (resolvedBytes > MAX_WORKFLOW_METADATA_BYTES) {
    return { jobs: [], errors: [`resolved workflow metadata exceeds ${MAX_WORKFLOW_METADATA_BYTES} byte limit`] };
  }
  const queue: Frame[] = [
    { ...root, contentBytes: resolvedBytes, prefix: "", inheritedNeeds: [], inputs: (root.contexts.inputs as Record<string, Json>) ?? {}, secrets: null, depth: 0 },
  ];

  while (queue.length > 0) {
    const frame = queue.shift()!;
    const plan = planWorkflow(frame.model, frame.contexts);
    for (const error of plan.errors) errors.push(frame.prefix ? `${frame.path}: ${error}` : error);
    // Each pending call needs at least one leaf job; reserve that slot before expanding a frame.
    if (jobs.length + queue.length + plan.jobs.length > MAX_WORKFLOW_JOBS) {
      return { jobs: [], errors: [...errors, `workflow exceeds ${MAX_WORKFLOW_JOBS} expanded jobs including reusable workflows`] };
    }
    // The root is stored once per run; called source is stored again for each leaf job.
    const leafBytes = frame.prefix ? plan.jobs.reduce((bytes, planned) => bytes + (planned.job.uses ? 0 : frame.contentBytes), 0) : 0;
    if (expandedBytes + leafBytes > MAX_WORKFLOW_METADATA_BYTES) {
      return { jobs: [], errors: [...errors, `expanded workflow content exceeds ${MAX_WORKFLOW_METADATA_BYTES} byte limit`] };
    }
    expandedBytes += leafBytes;

    for (const planned of plan.jobs) {
      const needs = mapNeeds(planned, frame);
      if (!planned.job.uses) {
        jobs.push(ordinaryJob(planned, frame, needs));
        continue;
      }
      if (frame.depth + 1 > MAX_CALL_DEPTH) {
        errors.push(`job "${planned.id}": reusable workflows may be nested at most ${MAX_CALL_DEPTH} deep`);
        continue;
      }
      const called = await resolve(planned.job.uses).catch((err: Error) => {
        errors.push(`job "${planned.id}": ${err.message}`);
        return null;
      });
      if (!called) continue;
      const contentBytes = Buffer.byteLength(called.content);
      if (resolvedBytes + contentBytes > MAX_WORKFLOW_METADATA_BYTES) {
        return { jobs: [], errors: [...errors, `job "${planned.id}": resolved workflow metadata exceeds ${MAX_WORKFLOW_METADATA_BYTES} byte limit`] };
      }
      resolvedBytes += contentBytes;
      const parsed = await parseWorkflowFile(called.path, called.content);
      if (!parsed.model) {
        errors.push(`job "${planned.id}": ${called.path} is not a valid workflow: ${parsed.errors.map((e) => e.message).join("; ")}`);
        continue;
      }
      const spec = callSpec(parsed.model);
      if (!spec) {
        errors.push(`job "${planned.id}": ${called.path} does not declare \`on: workflow_call\``);
        continue;
      }
      const frameForLeg = { ...frame, contexts: { ...frame.contexts, matrix: Object.keys(planned.matrix).length > 0 ? planned.matrix : null } };
      const passed = evaluateEnv(planned.job.with, { contexts: frameForLeg.contexts });
      const callErrors: string[] = [];
      const inputs = resolveInputs(spec.inputs, passed as Record<string, Json>, callErrors);
      const secrets = composeSecrets(frame.secrets, secretsOf(planned.job, frameForLeg.contexts, callErrors));
      for (const [name, declared] of Object.entries(spec.secrets)) {
        if (declared.required && secrets !== "inherit" && secrets !== null && !(name in secrets)) {
          callErrors.push(`secret "${name}" is required by ${called.path}`);
        }
      }
      if (callErrors.length > 0) {
        errors.push(...callErrors.map((message) => `job "${planned.id}": ${message}`));
        continue;
      }

      queue.push({
        content: called.content,
        contentBytes,
        path: called.path,
        model: parsed.model,
        contexts: { ...frame.contexts, inputs: inputs as Json, needs: {}, matrix: null },
        prefix: `${planned.id} / `,
        inheritedNeeds: needs,
        parentKey: frame.parentKey ?? planned.key,
        inputs,
        secrets,
        callerIf: bothConditions(frame.callerIf, planned.if),
        callOutputs: spec.outputs,
        depth: frame.depth + 1,
      });
    }
  }
  return { jobs, errors };
}

/** A job's `needs`, in the key space of the run rather than of its own workflow. */
function mapNeeds(planned: PlannedJob, frame: Frame): string[] {
  if (planned.needs.length === 0) return frame.inheritedNeeds;
  return planned.needs.map((need) => `${frame.prefix}${need}`);
}

function ordinaryJob(planned: PlannedJob, frame: Frame, needs: string[]): ExpandedJob {
  const isCalled = frame.prefix.length > 0;
  return {
    key: `${frame.prefix}${planned.key}`,
    legId: `${frame.prefix}${planned.id}`,
    name: isCalled ? `${frame.prefix}${planned.name}` : planned.name,
    matrix: planned.matrix,
    needs,
    labels: planned.labels,
    if: bothConditions(frame.callerIf, planned.if),
    parentKey: frame.parentKey,
    workflowContent: isCalled ? frame.content : undefined,
    workflowPath: isCalled ? frame.path : undefined,
    execJobKey: planned.key,
    execLegId: planned.id,
    inputs: frame.inputs,
    secrets: frame.secrets,
    callOutputs: frame.callOutputs,
    concurrency: concurrencyOf(planned.job.concurrency, frame.contexts),
  };
}

/**
 * The outputs a calling job hands on, once every job of the called workflow has finished:
 * `on.workflow_call.outputs` evaluated against those jobs' own outputs.
 */
export function callOutputs(spec: Record<string, string>, jobs: Record<string, { result: string; outputs: Record<string, Json> }>): Record<string, string> {
  const out: Record<string, string> = {};
  const contexts: Contexts = { jobs: jobs as unknown as Json, github: {}, env: {}, inputs: {}, secrets: {}, needs: {}, vars: {} };
  for (const [name, text] of Object.entries(spec)) {
    try {
      out[name] = interpolate(text, contexts);
    } catch {
      // An output that cannot be evaluated is simply absent, the way an unset output is.
    }
  }
  return out;
}

function interpolate(text: string, contexts: Contexts): string {
  const match = /^\$\{\{([\s\S]*)\}\}$/.exec(text.trim());
  if (!match) return text;
  const value = evaluateExpression(match[1]!.trim(), { contexts });
  return value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
}
