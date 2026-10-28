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
import { treeEntries } from "../git/tree.ts";
import { MAX_METADATA_BYTES, readCommitMetadata } from "./actions.ts";
import { buildModel, type WorkflowModel } from "./model.ts";

export const WORKFLOW_DIR = ".github/workflows";
const MAX_WORKFLOW_FILES = 128;
export const MAX_WORKFLOW_METADATA_BYTES = 8 * 1024 * 1024;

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

async function* commitWorkflows(gitDir: string, sha: string): AsyncGenerator<{ path: string; bytes: number }> {
  for await (const entry of treeEntries(gitDir, sha, { paths: [`${WORKFLOW_DIR}/`] })) {
    if (entry.type !== "blob" || !isWorkflowFile(entry.path)) continue;
    // Invalid modes and oversized files get individual diagnostics without reading their blobs.
    const size = entry.size;
    const bytes = /^(100644|100755)$/.test(entry.mode) && size !== null && Number.isSafeInteger(size) && size <= MAX_METADATA_BYTES ? size : 0;
    yield { path: entry.path, bytes };
  }
}

/**
 * Parses every workflow at a commit in a bare repo, reading blobs straight out of the object
 * database — a run never needs a checkout to know what it should do.
 */
export async function loadWorkflowsFromCommit(gitDir: string, commit: string): Promise<LoadedWorkflow[]> {
  // A repo that has been deleted, or a commit that is not there, simply has no workflows.
  const resolved = await git(["rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`], { cwd: gitDir }).catch(() => null);
  if (!resolved || resolved.code !== 0) return [];
  const sha = resolved.stdout.trim();
  const out: LoadedWorkflow[] = [];
  let bytes = 0;
  try {
    for await (const entry of commitWorkflows(gitDir, sha)) {
      const { path } = entry;
      if (out.length >= MAX_WORKFLOW_FILES || bytes + entry.bytes > MAX_WORKFLOW_METADATA_BYTES) {
        out.push({ path, name: path, content: "", errors: [{ message: `workflow discovery exceeds ${MAX_WORKFLOW_FILES} files or ${MAX_WORKFLOW_METADATA_BYTES} metadata bytes` }] });
        break;
      }
      bytes += entry.bytes;
      try {
        out.push(await parseWorkflowFile(path, await readCommitMetadata(gitDir, sha, path)));
      } catch (err) {
        out.push({ path, name: path, content: "", errors: [{ message: err instanceof Error ? err.message : String(err) }] });
      }
    }
  } catch (err) {
    out.push({ path: WORKFLOW_DIR, name: WORKFLOW_DIR, content: "", errors: [{ message: err instanceof Error ? err.message : String(err) }] });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
