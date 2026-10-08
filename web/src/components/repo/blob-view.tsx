import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Download, FileCode2, Link2 } from "lucide-react";
import { segment, segmented } from "@/components/controls";
import { useEffect, useMemo, useState } from "react";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
import { AppLink } from "@/components/app-link";
import { Markdown } from "@/components/markdown";
import { NotFound } from "@/components/not-found";
import { api, ApiError } from "@/lib/api";
import { languageFor, languageLabel } from "@/lib/language";
import { blobHref, commitsHref, formatBytes, isImage, isMarkdown, looksBinary, MAX_VIEW_BYTES, rawPath, rawUrl, treeHref } from "@/lib/repo-paths";
import { Box, BoxHeader } from "./bits";
import { CodePanel, splitLines } from "./code-panel";
import { CopyButton } from "./clone-box";
import { repoKey, useLastCommit } from "./use-repo";
import { LastCommitStrip, toolLink, useTree } from "./tree-view";

type Content = { kind: "text"; text: string } | { kind: "binary" };

/** A file page: last-commit strip, file facts and actions, then the highlighted source, rendered markdown, an image, or a download link. */
export function BlobView({ owner, repo, gitRef, path }: { owner: string; repo: string; gitRef: string; path: string }) {
  const navigate = useNavigate();
  const tree = useTree(owner, repo, gitRef, path);
  const last = useLastCommit(owner, repo, gitRef, path, tree.isSuccess);
  const [mode, setMode] = useState<"preview" | "code">("preview");

  const isDir = tree.data?.type === "tree";
  useEffect(() => {
    if (isDir) void navigate({ to: treeHref(owner, repo, gitRef, path) as "/", replace: true });
  }, [isDir, navigate, owner, repo, gitRef, path]);

  const entry = tree.data && tree.data.type !== "tree" ? tree.data.entry : null;
  const size = entry?.size ?? 0;
  const image = isImage(path);
  const tooBig = size > MAX_VIEW_BYTES;
  const fetchable = !!entry && entry.type === "blob" && !image && !tooBig;

  const content = useQuery({
    queryKey: [...repoKey(owner, repo), "raw", gitRef, path, entry?.sha],
    queryFn: async (): Promise<Content> => {
      const bytes = await api.bytes(rawPath(owner, repo, gitRef, path));
      return looksBinary(bytes) ? { kind: "binary" } : { kind: "text", text: new TextDecoder().decode(bytes) };
    },
    enabled: fetchable,
    retry: false,
  });

  const lineCount = useMemo(() => (content.data?.kind === "text" ? splitLines(content.data.text).length : null), [content.data]);

  if (tree.error instanceof ApiError && tree.error.isNotFound) return <NotFound />;
  if (tree.error) return <p className="py-3 text-[var(--er)]">{tree.error.message}</p>;
  if (!tree.data || isDir) return <p className="py-3 text-[var(--mu)]">Loading…</p>;
  if (!entry || entry.type !== "blob") return <p className="py-3 text-[var(--mu)]">This path is a submodule; there is no file to show.</p>;

  const name = path.slice(path.lastIndexOf("/") + 1);
  const md = isMarkdown(name);
  const top = last.data;
  const download = (
    <p className="flex flex-col items-center gap-2 px-6 py-12 text-center text-[var(--mu)]">
      <Download size={20} />
      <span>
        {tooBig ? `This file is too large to show (${formatBytes(size)}).` : "This is a binary file."}{" "}
        <a href={rawUrl(owner, repo, gitRef, path)} download={name} className="font-medium text-[var(--lk)] hover:underline">
          Download raw ({formatBytes(size)})
        </a>
      </span>
    </p>
  );

  let body;
  if (image) {
    body = (
      <div className="flex justify-center bg-[repeating-conic-gradient(var(--hd)_0_25%,var(--pn)_0_50%)] bg-[length:16px_16px] p-6">
        <img src={rawUrl(owner, repo, gitRef, path)} alt={name} className="max-h-[600px] max-w-full" />
      </div>
    );
  } else if (tooBig) body = download;
  else if (content.isLoading) body = <p className="px-4 py-6 text-[var(--mu)]">Loading…</p>;
  else if (content.error) body = <p className="px-4 py-6 text-[var(--er)]">{content.error.message}</p>;
  else if (content.data?.kind === "binary") body = download;
  else if (content.data?.kind === "text") {
    body =
      md && mode === "preview" ? (
        <Markdown content={content.data.text} className="prose-md px-4 py-5 md:px-8 md:py-7" />
      ) : (
        <CodePanel code={content.data.text} filename={name} cacheKey={`${tree.data.commit}:${path}`} />
      );
  }

  const text = content.data?.kind === "text" ? content.data.text : null;
  const facts = [lineCount !== null && `${lineCount} ${lineCount === 1 ? "line" : "lines"}`, formatBytes(size), !image && text !== null && languageLabel(languageFor(name))].filter(Boolean);

  const compact = (
    <CompactBar
      actions={
        <>
          <a href={rawUrl(owner, repo, gitRef, path)} className={toolLink}>
            Raw
          </a>
          {text !== null && <CopyButton text={text} what="File contents copied" label="Copy file contents" className="size-6" />}
        </>
      }
    >
      <FileCode2 size={16} className="shrink-0 text-[var(--mu)]" />
      <code className="hidden shrink-0 rounded-md bg-[var(--hd)] px-1.5 py-px text-xs text-[var(--mu)] sm:inline">{gitRef}</code>
      <CompactTitle className="mono text-[13px] font-normal">
        <span className="text-[var(--mu)]">{path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : ""}</span>
        <span className="font-semibold">{name}</span>
      </CompactTitle>
      <span className="mono hidden shrink-0 text-xs text-[var(--mu)] lg:inline">{facts.join(" · ")}</span>
    </CompactBar>
  );

  return (
    <Box>
      <CollapsibleHeader compact={compact}>
      <LastCommitStrip owner={owner} repo={repo} commit={top} historyHref={`${commitsHref(owner, repo, gitRef)}?path=${encodeURIComponent(path)}`} fallback={name} />
      <BoxHeader className="min-h-11 bg-[var(--pn)]">
        {md && text !== null && (
          <span className={segmented} role="group" aria-label="View">
            <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")} className={segment}>
              Preview
            </button>
            <button type="button" aria-pressed={mode === "code"} onClick={() => setMode("code")} className={segment}>
              Code
            </button>
          </span>
        )}
        <span className="mono min-w-0 truncate text-xs text-[var(--mu)]">{facts.join("  ·  ")}</span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <a href={rawUrl(owner, repo, gitRef, path)} className={toolLink}>
            Raw
          </a>
          {text !== null && <CopyButton text={text} what="File contents copied" label="Copy file contents" className="size-6" />}
          <a href={rawUrl(owner, repo, gitRef, path)} download={name} aria-label="Download" title="Download" className={`${toolLink} px-1.5`}>
            <Download size={14} />
          </a>
          <AppLink href={blobHref(owner, repo, tree.data.commit, path)} aria-label="Permalink" title="Permalink to this commit" className={`${toolLink} hidden px-1.5 sm:inline-flex`}>
            <Link2 size={14} />
          </AppLink>
        </span>
      </BoxHeader>
      </CollapsibleHeader>
      {body}
    </Box>
  );
}
