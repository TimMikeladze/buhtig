import { useEffect, useMemo, useState } from "react";
import { AppLink } from "@/components/app-link";
import { parsePatch, changeBar, type Hunk } from "@/lib/diff";
import { highlightLines, languageFor } from "@/lib/highlight";
import { blobHref } from "@/lib/repo-paths";
import type { DiffFile } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Box, BoxHeader } from "./bits";

export interface DiffViewerProps {
  files: DiffFile[];
  /** When given, files too large to show link to their full content at `ref`. */
  blob?: { owner: string; repo: string; ref: string };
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

/** Per-line highlighted HTML for each hunk: the new side (context + added) and the old side (context + removed) each highlighted in one pass. */
async function highlightHunks(lang: string, hunks: Hunk[]): Promise<(string | null)[][]> {
  return Promise.all(
    hunks.map(async (h) => {
      const newIdx = h.lines.flatMap((l, i) => (l.type === "ctx" || l.type === "add" ? [i] : []));
      const oldIdx = h.lines.flatMap((l, i) => (l.type === "del" ? [i] : []));
      const out: (string | null)[] = h.lines.map(() => null);
      const [newHtml, oldHtml] = await Promise.all([
        highlightLines(lang, newIdx.map((i) => h.lines[i]!.text).join("\n")),
        // removed lines alone (context is already covered by the new side)
        highlightLines(lang, oldIdx.map((i) => h.lines[i]!.text).join("\n")),
      ]);
      newIdx.forEach((li, k) => (out[li] = newHtml?.[k] ?? null));
      oldIdx.forEach((li, k) => (out[li] = oldHtml?.[k] ?? null));
      return out;
    }),
  );
}

function useHunkHighlight(filename: string, hunks: Hunk[]): (string | null)[][] | null {
  const [state, setState] = useState<{ hunks: Hunk[]; html: (string | null)[][] } | null>(null);
  const lang = languageFor(filename);
  useEffect(() => {
    if (!lang || hunks.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void highlightHunks(lang, hunks).then((html) => {
        if (!cancelled) setState({ hunks, html });
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [lang, hunks]);
  return state?.hunks === hunks ? state.html : null;
}

const MARKER = { add: "+", del: "-", ctx: " ", meta: "" } as const;

function FileDiff({ file, id, blob }: { file: DiffFile; id: string; blob?: DiffViewerProps["blob"] }) {
  const hunks = useMemo(() => (file.patch ? parsePatch(file.patch) : []), [file.patch]);
  const html = useHunkHighlight(file.filename, hunks);

  let note: string | null = null;
  if (file.binary) note = "Binary file not shown";
  else if (!file.patch) note = file.status === "renamed" && file.changes === 0 ? "File renamed without changes" : "Diff not shown (empty or too large)";

  return (
    <Box id={id} className="scroll-mt-2">
      <BoxHeader className="text-[11px]">
        <b className="min-w-0 truncate font-semibold text-[var(--tx)]">
          {file.previous_filename && file.previous_filename !== file.filename ? `${file.previous_filename} → ` : ""}
          {file.filename}
        </b>
        {STATUS_LABEL[file.status] && <span>{STATUS_LABEL[file.status]}</span>}
        <span className="ml-auto">
          <Counts additions={file.additions} deletions={file.deletions} />
        </span>
        {blob && file.status !== "removed" && (
          <AppLink href={blobHref(blob.owner, blob.repo, blob.ref, file.filename)} className="text-[var(--mu)] hover:text-[var(--tx)]">
            view file
          </AppLink>
        )}
      </BoxHeader>
      {note && <p className="px-2.5 py-2 text-[var(--mu)]">{note}</p>}
      {hunks.length > 0 && (
        <div className="overflow-x-auto text-[11px] leading-[18px] md:text-xs">
          <div className="w-max min-w-full">
            {hunks.map((h, hi) => (
              <div key={hi}>
                <div className="bg-[var(--hd)] pl-2 text-[var(--mu)] whitespace-pre">{h.header}</div>
                {h.lines.map((l, li) => {
                  if (l.type === "meta") {
                    return (
                      <div key={li} className="pl-[52px] text-[var(--mu)] italic whitespace-pre md:pl-[86px]">
                        {l.text}
                      </div>
                    );
                  }
                  const rendered = html?.[hi]?.[li];
                  return (
                    <div key={li} className={cn("flex", l.type === "add" && "bg-[var(--ad)]", l.type === "del" && "bg-[var(--de)]")}>
                      <span className={cn("w-6 shrink-0 select-none pr-1.5 text-right text-[var(--mu)] opacity-75 md:w-[38px]", l.type === "del" && "bg-[var(--dew)]")}>{l.oldNo ?? ""}</span>
                      <span className={cn("w-6 shrink-0 select-none pr-1.5 text-right text-[var(--mu)] opacity-75 md:w-[38px]", l.type === "add" && "bg-[var(--adw)]")}>{l.newNo ?? ""}</span>
                      <code className="flex-1 whitespace-pre pl-1.5 pr-3">
                        <span className="inline-block w-3 select-none">{MARKER[l.type]}</span>
                        {rendered ? (
                          // highlight.js output: text is HTML-escaped, spans carry only `hljs-*` classes
                          <span dangerouslySetInnerHTML={{ __html: rendered }} />
                        ) : (
                          l.text
                        )}
                      </code>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </Box>
  );
}

/** A changed-files summary (names, +/- counts, change bars) followed by one diff per file. Used by commits, compare and pull requests. */
export function DiffViewer({ files, blob, className }: DiffViewerProps) {
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  if (files.length === 0) return <p className="py-3 text-[var(--mu)]">No changes.</p>;
  return (
    <div className={className}>
      <Box>
        <BoxHeader className="text-[11px]">
          <b className="font-semibold text-[var(--tx)]">
            {files.length} {files.length === 1 ? "file" : "files"} changed
          </b>
          <span className="ml-auto">
            <Counts additions={additions} deletions={deletions} />
          </span>
        </BoxHeader>
        {files.map((f, i) => (
          <div key={f.filename + i} className="flex h-5 items-center gap-2.5 border-b border-[var(--bd)] px-2.5 last:border-b-0">
            <a href={`#diff-${i}`} className="min-w-0 flex-1 truncate text-[var(--lk)]">
              {f.filename}
            </a>
            <Counts additions={f.additions} deletions={f.deletions} />
            <ChangeBar additions={f.additions} deletions={f.deletions} />
          </div>
        ))}
      </Box>
      {files.map((f, i) => (
        <FileDiff key={f.filename + i} id={`diff-${i}`} file={f} blob={blob} />
      ))}
    </div>
  );
}
