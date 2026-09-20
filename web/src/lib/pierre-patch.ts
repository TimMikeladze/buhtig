import type { DiffFile } from "./types";

/** Files with hunks, and where each sat in the original list. */
export interface PatchInput {
  index: number;
  file: DiffFile;
}

/** Git status for a changed file, in the vocabulary `@pierre/trees` uses. */
export function gitStatusFor(file: DiffFile): "added" | "deleted" | "renamed" | "modified" {
  if (file.status === "added") return "added";
  if (file.status === "removed") return "deleted";
  if (file.status === "renamed" || file.status === "copied") return "renamed";
  return "modified";
}

/** The files we can actually draw a diff for: everything with hunk text. */
export function patchable(files: DiffFile[]): PatchInput[] {
  return files.flatMap((file, index) => (file.patch ? [{ index, file }] : []));
}

const quote = (path: string) => (/[\s"\\]/.test(path) ? JSON.stringify(path) : path);

/**
 * A git-format patch for one file. Our API hands back hunks only (no
 * `diff --git` header), and `@pierre/diffs` parses whole patches, so the
 * header is rebuilt here from the file's status.
 */
export function filePatch(file: DiffFile): string {
  const old = file.previous_filename ?? file.filename;
  const head = [`diff --git a/${quote(old)} b/${quote(file.filename)}`];
  if (file.status === "added") head.push("new file mode 100644");
  else if (file.status === "removed") head.push("deleted file mode 100644");
  else if (old !== file.filename) head.push(`similarity index 90%`, `rename from ${quote(old)}`, `rename to ${quote(file.filename)}`);
  head.push(file.status === "added" ? "--- /dev/null" : `--- a/${quote(old)}`);
  head.push(file.status === "removed" ? "+++ /dev/null" : `+++ b/${quote(file.filename)}`);
  return `${head.join("\n")}\n${file.patch!.replace(/\n*$/, "\n")}`;
}

/** One patch covering every file that has hunks, in list order. */
export function toPatch(files: DiffFile[]): string {
  return patchable(files)
    .map(({ file }) => filePatch(file))
    .join("");
}

/** Why a file has no diff to show, or null when it has one. */
export function diffNote(file: DiffFile): string | null {
  if (file.patch) return null;
  if (file.binary) return "Binary file not shown";
  if ((file.status === "renamed" || file.status === "copied") && file.changes === 0) return "File renamed without changes";
  return "Diff not shown (empty or too large)";
}
