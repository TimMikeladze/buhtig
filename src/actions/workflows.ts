/**
 * Finding, parsing and validating `.github/workflows/*.yml`.
 *
 * Parsing and validation are GitHub's own (`@actions/workflow-parser`), which carries the real
 * workflow schema, so an error here is the error GitHub would report, with the same line and column
 * — down to `needs` that names a job which does not exist, and cycles in the job graph. What we add
 * is discovery (from a working tree or from a commit, without checking it out).
 */
import { NoOperationTraceWriter, convertWorkflowTemplate, parseWorkflow } from "@actions/workflow-parser";
import type { WorkflowTemplate } from "@actions/workflow-parser/model/workflow-template";
import { git } from "../git/exec.ts";
import { buildModel, type WorkflowModel } from "./model.ts";

export const WORKFLOW_DIR = ".github/workflows";

export interface WorkflowDiagnostic {
  message: string;
  line?: number;
  col?: number;
}

export interface LoadedWorkflow {
  /** Repo-relative path, e.g. `.github/workflows/ci.yml`. */
  path: string;
  /** `name:` if the workflow set one, else the path. */
  name: string;
  content: string;
  /** Validated shape, and the source of `on:`. Absent when the workflow has errors. */
  template?: WorkflowTemplate;
  /** What the planner and executor read: everything the template drops. */
  model?: WorkflowModel;
  errors: WorkflowDiagnostic[];
}

function isWorkflowFile(path: string): boolean {
  return path.endsWith(".yml") || path.endsWith(".yaml");
}

/**
 * Parses and validates one workflow file. Never throws: a broken workflow comes back with `errors`
 * and no template, so one bad file does not stop the rest of the repo from running.
 */
export async function parseWorkflowFile(path: string, content: string): Promise<LoadedWorkflow> {
  const loaded: LoadedWorkflow = { path, name: path, content, errors: [] };
  try {
    const result = parseWorkflow({ name: path, content }, new NoOperationTraceWriter());
    for (const err of result.context.errors.getErrors()) {
      loaded.errors.push({ message: err.message, line: err.range?.start.line, col: err.range?.start.column });
    }
    if (!result.value || loaded.errors.length > 0) return loaded;
    const template = await convertWorkflowTemplate(result.context, result.value);
    for (const err of template.errors ?? []) loaded.errors.push({ message: err.Message });
    if (loaded.errors.length > 0) return loaded;
    loaded.name = workflowName(content) ?? path;
    loaded.template = template;
    loaded.model = buildModel(result.value);
  } catch (err) {
    loaded.errors.push({ message: (err as Error).message });
  }
  return loaded;
}

/**
 * The template drops the workflow's own `name:`, so read it off the source. Only a top-level
 * literal counts; `name:` does not take expressions.
 */
function workflowName(content: string): string | undefined {
  const match = /^name:\s*(.+?)\s*$/m.exec(content);
  const raw = match?.[1];
  if (!raw) return undefined;
  return raw.replace(/^["'](.*)["']$/, "$1");
}

/** Parses every workflow in a working tree (`<root>/.github/workflows`). Missing directory is not an error. */
export async function loadWorkflowsFromDir(root: string): Promise<LoadedWorkflow[]> {
  const dir = `${root}/${WORKFLOW_DIR}`;
  const out: LoadedWorkflow[] = [];
  const names: string[] = [];
  try {
    for await (const name of new Bun.Glob("*.{yml,yaml}").scan({ cwd: dir, onlyFiles: true })) names.push(name);
  } catch {
    return out; // a repo with no .github/workflows simply has no workflows
  }
  for (const name of names.sort()) {
    const path = `${WORKFLOW_DIR}/${name}`;
    out.push(await parseWorkflowFile(path, await Bun.file(`${dir}/${name}`).text()));
  }
  return out;
}

/**
 * Parses every workflow at a commit in a bare repo, reading blobs straight out of the object
 * database — a run never needs a checkout to know what it should do.
 */
export async function loadWorkflowsFromCommit(gitDir: string, commit: string): Promise<LoadedWorkflow[]> {
  // A repo that has been deleted, or a commit that is not there, simply has no workflows.
  const listed = await git(["ls-tree", "-z", "--full-name", commit, `${WORKFLOW_DIR}/`], { cwd: gitDir }).catch(() => ({ code: 1, stdout: "", stderr: "" }));
  if (listed.code !== 0) return [];
  const out: LoadedWorkflow[] = [];
  for (const entry of listed.stdout.split("\0")) {
    if (!entry) continue;
    // "<mode> <type> <sha>\t<path>"
    const [meta, path] = entry.split("\t");
    const parts = meta?.split(" ") ?? [];
    if (parts[1] !== "blob" || !path || !isWorkflowFile(path)) continue;
    const blob = await git(["cat-file", "blob", parts[2] ?? ""], { cwd: gitDir }).catch(() => ({ code: 1, stdout: "", stderr: "" }));
    if (blob.code !== 0) continue;
    out.push(await parseWorkflowFile(path, blob.stdout));
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
