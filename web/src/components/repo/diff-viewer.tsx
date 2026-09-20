import { CodeView, type CodeViewHandle, type CodeViewItem } from "@pierre/diffs/react";
import type { FileContents, FileDiffLoadedFiles, FileDiffMetadata } from "@pierre/diffs";
import { useMemo, useRef, useState } from "react";
import { AppLink } from "@/components/app-link";
import { api } from "@/lib/api";
import { changeBar } from "@/lib/diff";
import { useCodePref, useCodeTheme, toFileDiffs, type DiffLayout } from "@/lib/pierre";
import { diffNote, gitStatusFor } from "@/lib/pierre-patch";
import { blobHref, rawPath } from "@/lib/repo-paths";
import type { DiffFile } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Box, BoxHeader, headerLink } from "./bits";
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
    <span className="whitespace-nowrap">
      {additions > 0 && <span className="text-[var(--ok)]">+{additions}</span>}
      {additions > 0 && deletions > 0 && " "}
      {deletions > 0 && <span className="text-[var(--er)]">-{deletions}</span>}
    </span>
  );
}

function ChangeBar({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="inline-flex gap-px" aria-hidden>
      {changeBar(additions, deletions).map((s, i) => (
        <i key={i} className={cn("size-[7px]", s === "add" ? "bg-[var(--ok)]" : s === "del" ? "bg-[var(--er)]" : "bg-[var(--mu)] opacity-30")} />
      ))}
    </span>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={cn(headerLink, on && "font-semibold text-[var(--tx)]")}>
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

  return (
    <div className={className}>
      <Box className="mb-2">
        <BoxHeader className="text-[11px]">
          <b className="font-semibold text-[var(--tx)]">
            {files.length} {files.length === 1 ? "file" : "files"} changed
          </b>
          <Counts additions={additions} deletions={deletions} />
          <span className="ml-auto flex items-center gap-2.5">
            <Toggle on={layout === "unified"} onClick={() => setLayout("unified")}>
              Unified
            </Toggle>
            <Toggle on={layout === "split"} onClick={() => setLayout("split")}>
              Split
            </Toggle>
            <Toggle on={wrap} onClick={() => setWrap(!wrap)}>
              Wrap
            </Toggle>
            <Toggle on={inlineChanges} onClick={() => setInlineChanges(!inlineChanges)}>
              Word diff
            </Toggle>
          </span>
        </BoxHeader>
        {notes.map(({ file, note }) => (
          <div key={file.filename} className="flex h-5 items-center gap-2.5 border-b border-[var(--bd)] px-2.5 last:border-b-0">
            <span className="min-w-0 flex-1 truncate text-[var(--tx)]">{file.filename}</span>
            <span className="text-[var(--mu)]">{note}</span>
            <ChangeBar additions={file.additions} deletions={file.deletions} />
          </div>
        ))}
      </Box>

      <div className="flex gap-2">
        <FileTree
          paths={paths}
          gitStatus={gitStatus}
          selectedPath={current}
          onSelect={show}
          expanded
          className="hidden w-[240px] shrink-0 rounded-[var(--radius)] border border-[var(--bd)] bg-[var(--pn)] lg:block"
          style={{ height: "calc(100vh - 190px)" }}
        />
        <div className="min-w-0 flex-1">
          <CodeView
            ref={view}
            items={items}
            className="rounded-[var(--radius)] border border-[var(--bd)] bg-[var(--pn)]"
            style={{ height: "calc(100vh - 190px)" }}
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
                <span className="flex items-center gap-2.5 text-[11px]">
                  {STATUS_LABEL[file.status] && <span className="text-[var(--mu)]">{STATUS_LABEL[file.status]}</span>}
                  {blob && file.status !== "removed" && (
                    <AppLink href={blobHref(blob.owner, blob.repo, blob.ref, file.filename)} className={headerLink}>
                      view file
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
