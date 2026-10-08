import { CodeView, type CodeViewHandle, type CodeViewItem } from "@pierre/diffs/react";
import type { FileContents, FileDiffLoadedFiles, FileDiffMetadata } from "@pierre/diffs";
import { FileSearch, WrapText } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { segment, segmented } from "@/components/controls";
import { AppLink } from "@/components/app-link";
import { api } from "@/lib/api";
import { changeBar } from "@/lib/diff";
import { useCodePref, useCodeTheme, toFileDiffs, type DiffLayout } from "@/lib/pierre";
import { diffNote, gitStatusFor } from "@/lib/pierre-patch";
import { blobHref, rawPath } from "@/lib/repo-paths";
import type { DiffFile } from "@/lib/types";
import { cn } from "@/lib/utils";
import { codeVars } from "./code-panel";
import { toolLink } from "./tree-view";
import { FileTree } from "./file-tree";

export interface DiffViewerProps {
  files: DiffFile[];
  /**
   * Where the changed files live. `ref` links a file to its full contents;
   * `base` additionally lets unchanged context expand to the whole file.
   */
  blob?: { owner: string; repo: string; ref: string; base?: string };
  className?: string;
}

const STATUS_LABEL: Record<string, string> = { added: "added", removed: "removed", renamed: "renamed", copied: "copied" };

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="mono whitespace-nowrap text-xs font-medium">
      <span className="text-[var(--ok)]">+{additions}</span> <span className="text-[var(--er)]">−{deletions}</span>
    </span>
  );
}

function ChangeBar({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="inline-flex gap-px" aria-hidden>
      {changeBar(additions, deletions).map((s, i) => (
        <i key={i} className={cn("size-2 rounded-[2px]", s === "add" ? "bg-[var(--ok)]" : s === "del" ? "bg-[var(--er)]" : "bg-[var(--mu)] opacity-30")} />
      ))}
    </span>
  );
}

/** Pixel height the diffs need when every file is drawn, so short diffs don't sit in a tall empty scroller. */
function estimateHeight(files: DiffFile[], split: boolean): number {
  return files.reduce((h, f) => {
    const patch = f.patch ?? "";
    const hunks = (patch.match(/^@@/gm) ?? []).length;
    const lines = patch ? patch.split("\n").length - hunks : 0;
    const drawn = split ? lines - Math.min(f.additions, f.deletions) : lines;
    return h + 46 + Math.max(drawn, 0) * 20 + hunks * 36;
  }, 8);
}

function Toggle({ on, onClick, children, label }: { on: boolean; onClick: () => void; children: React.ReactNode; label: string }) {
  return (
    <button type="button" aria-pressed={on} title={label} onClick={onClick} className={cn(segment, "border border-transparent")}>
      {children}
    </button>
  );
}

/** Fetches both sides of a file so `@pierre/diffs` can expand unchanged context to the full file. */
function contentsLoader(blob: NonNullable<DiffViewerProps["blob"]> & { base: string }, byName: Map<string, DiffFile>) {
  const read = async (ref: string, path: string): Promise<FileContents> => ({
    name: path,
    contents: new TextDecoder().decode(await api.bytes(rawPath(blob.owner, blob.repo, ref, path))),
    cacheKey: `${ref}:${path}`,
  });
  return async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
    const file = byName.get(fileDiff.name);
    const old = fileDiff.prevName ?? fileDiff.name;
    if (file?.status === "added") return { oldFile: null, newFile: await read(blob.ref, fileDiff.name) };
    const [oldFile, newFile] = await Promise.all([read(blob.base, old), read(blob.ref, fileDiff.name)]);
    return { oldFile, newFile };
  };
}

/**
 * Every changed file in one virtualized `CodeView`, with a tree of the changed
 * files beside it. Used by commits, compare and pull requests.
 */
export function DiffViewer({ files, blob, className }: DiffViewerProps) {
  const themeType = useCodeTheme();
  const [layout, setLayout] = useCodePref<DiffLayout>("layout", "unified");
  const [wrap, setWrap] = useCodePref<boolean>("wrap", false);
  const [inlineChanges, setInlineChanges] = useCodePref<boolean>("inline", true);
  const view = useRef<CodeViewHandle<undefined, undefined>>(null);
  const [current, setCurrent] = useState<string | null>(files[0]?.filename ?? null);

  const diffs = useMemo(() => toFileDiffs(files), [files]);
  const byName = useMemo(() => new Map(files.map((f) => [f.filename, f])), [files]);
  const items = useMemo<CodeViewItem<undefined>[]>(
    () => diffs.flatMap((fileDiff, i) => (fileDiff ? [{ id: files[i]!.filename, type: "diff" as const, fileDiff }] : [])),
    [diffs, files],
  );
  const paths = useMemo(() => files.map((f) => f.filename), [files]);
  const gitStatus = useMemo(() => files.map((f) => ({ path: f.filename, status: gitStatusFor(f) })), [files]);
  const notes = files.flatMap((f) => (diffNote(f) ? [{ file: f, note: diffNote(f)! }] : []));

  const loadDiffFiles = useMemo(
    () => (blob?.base ? contentsLoader({ ...blob, base: blob.base }, byName) : undefined),
    [blob, byName],
  );

  if (files.length === 0) return <p className="py-3 text-[var(--mu)]">No changes.</p>;

  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);

  const show = (path: string) => {
    setCurrent(path);
    view.current?.scrollTo({ type: "item", id: path, align: "start", behavior: "smooth" });
  };

  const height = `min(${estimateHeight(files, layout === "split")}px, calc(100dvh - 96px))`;
  const treeHeight = `min(${Math.max(files.length + new Set(paths.flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/")))).size, 2) * 30 + 52}px, calc(100dvh - 96px))`;

  return (
    <div className={className}>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-[13px] font-semibold text-[var(--tx)]">
          {files.length} {files.length === 1 ? "file" : "files"} changed
        </span>
        <Counts additions={additions} deletions={deletions} />
        <ChangeBar additions={additions} deletions={deletions} />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <span className={segmented} role="group" aria-label="Diff layout">
            <button type="button" aria-pressed={layout === "unified"} onClick={() => setLayout("unified")} className={segment}>
              Unified
            </button>
            <button type="button" aria-pressed={layout === "split"} onClick={() => setLayout("split")} className={segment}>
              Split
            </button>
          </span>
          <span className={segmented} role="group" aria-label="Diff options">
            <Toggle on={wrap} onClick={() => setWrap(!wrap)} label="Wrap long lines">
              <WrapText size={13} /> Wrap
            </Toggle>
            <Toggle on={inlineChanges} onClick={() => setInlineChanges(!inlineChanges)} label="Highlight changed words">
              Word diff
            </Toggle>
          </span>
        </span>
      </div>
      {notes.length > 0 && (
        <div className="mb-3 overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
          {notes.map(({ file, note }) => (
            <div key={file.filename} className="flex h-9 items-center gap-3 border-b border-[var(--bd)] px-4 last:border-b-0">
              <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--tx)]">{file.filename}</span>
              <span className="text-xs text-[var(--mu)]">{note}</span>
              <ChangeBar additions={file.additions} deletions={file.deletions} />
            </div>
          ))}
        </div>
      )}

      <div className="flex items-start gap-4">
        <div className="sticky top-4 hidden w-[256px] shrink-0 lg:block">
          <FileTree
            paths={paths}
            gitStatus={gitStatus}
            selectedPath={current}
            onSelect={show}
            expanded
            className="block overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]"
            style={{ height: treeHeight }}
          />
        </div>
        <div className="min-w-0 flex-1">
          <CodeView
            ref={view}
            items={items}
            className="overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]"
            style={{ ...codeVars, height }}
            options={{
              themeType,
              diffStyle: layout,
              overflow: wrap ? "wrap" : "scroll",
              lineDiffType: inlineChanges ? "word-alt" : "none",
              hunkSeparators: "line-info",
              stickyHeaders: true,
              expandUnchanged: false,
              loadDiffFiles,
              enableLineSelection: true,
              lineHoverHighlight: "number",
            }}
            renderHeaderMetadata={(item) => {
              const file = byName.get(item.id);
              if (!file) return null;
              return (
                <span className="flex items-center gap-2 text-xs">
                  {STATUS_LABEL[file.status] && (
                    <span className="rounded-full border border-[var(--bd2)] px-1.5 text-[11px] leading-[16px] text-[var(--mu)]">{STATUS_LABEL[file.status]}</span>
                  )}
                  {blob && file.status !== "removed" && (
                    <AppLink href={blobHref(blob.owner, blob.repo, blob.ref, file.filename)} className={toolLink} title="View file">
                      <FileSearch size={13} /> View
                    </AppLink>
                  )}
                </span>
              );
            }}
          />
        </div>
      </div>
    </div>
  );
}
