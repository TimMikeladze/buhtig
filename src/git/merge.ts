import { git, gitOk } from "./exec.ts";

export type MergeTreeResult =
  | { status: "clean"; tree: string }
  | { status: "conflict"; tree: string; files: string[] }
  /** Git could not compute a merge (unrelated histories, missing objects). */
  | { status: "unknown"; error: string };

/**
 * Merges two commits in memory with `git merge-tree --write-tree`: no working tree, no index.
 * The resulting tree is written to the object database even when it holds conflict markers.
 * `base` is the branch being merged into, so a conflicting result is reported from its point of view.
 */
export async function mergeTree(dir: string, base: string, head: string): Promise<MergeTreeResult> {
  const r = await git(["--git-dir", dir, "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", base, head]);
  const fields = r.stdout.split("\0");
  const tree = fields[0] ?? "";
  if (r.code === 0 && /^[0-9a-f]{40,64}$/.test(tree)) return { status: "clean", tree };
  if (r.code === 1 && /^[0-9a-f]{40,64}$/.test(tree)) {
    // After the tree: the conflicted paths, then an empty field. Messages were suppressed.
    const files: string[] = [];
    for (const f of fields.slice(1)) {
      if (f === "") break;
      if (!files.includes(f)) files.push(f);
    }
    return { status: "conflict", tree, files };
  }
  return { status: "unknown", error: r.stderr.trim() || `git merge-tree exited with ${r.code}` };
}

/** True when `ancestor` is reachable from `descendant` (or they are the same commit). */
export async function isAncestor(dir: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await git(["--git-dir", dir, "merge-base", "--is-ancestor", ancestor, descendant])).code === 0;
}

/** Writes a commit object for `tree` with the given parents. Author and committer are the server identity from the git env. */
export async function commitTree(dir: string, tree: string, parents: string[], message: string): Promise<string> {
  const args = ["--git-dir", dir, "commit-tree", tree];
  for (const p of parents) args.push("-p", p);
  return gitOk([...args, "-F", "-"], { stdin: message.endsWith("\n") ? message : message + "\n" });
}

/** Thrown by updateRef when the ref no longer holds the expected value. */
export class RefMovedError extends Error {
  constructor(ref: string) {
    super(`${ref} changed while it was being updated`);
    this.name = "RefMovedError";
  }
}

/** Moves `ref` to `next` only if it still points at `expectedOld` (compare-and-swap). */
export async function updateRef(dir: string, ref: string, next: string, expectedOld: string, reason: string): Promise<void> {
  const r = await git(["--git-dir", dir, "update-ref", "-m", reason, ref, next, expectedOld]);
  if (r.code !== 0) throw new RefMovedError(ref);
}

export interface MergeResult {
  sha: string;
  /** The base branch's tip before the merge. */
  previous: string;
}

export interface MergeRequest {
  dir: string;
  /** Full ref of the branch to advance, e.g. `refs/heads/main`. */
  baseRef: string;
  base: string;
  head: string;
  tree: string;
  method: "merge" | "squash";
  message: string;
}

/**
 * Writes the merge commit (parents base, head) or the squash commit (parent base, the merged tree) and advances
 * `baseRef` from `base` to it. Fails with RefMovedError if the branch moved meanwhile.
 */
export async function writeMerge(req: MergeRequest): Promise<MergeResult> {
  const parents = req.method === "merge" ? [req.base, req.head] : [req.base];
  const sha = await commitTree(req.dir, req.tree, parents, req.message);
  await updateRef(req.dir, req.baseRef, sha, req.base, `buhtig: ${req.method}`);
  return { sha, previous: req.base };
}
