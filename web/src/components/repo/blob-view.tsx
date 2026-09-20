import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AppLink } from "@/components/app-link";
import { Markdown } from "@/components/markdown";
import { NotFound } from "@/components/not-found";
import { RelativeTime } from "@/components/relative-time";
import { api, ApiError } from "@/lib/api";
import { languageFor, languageLabel } from "@/lib/language";
import { blobHref, commitsHref, formatBytes, isImage, isMarkdown, looksBinary, MAX_VIEW_BYTES, rawPath, rawUrl, splitMessage, treeHref } from "@/lib/repo-paths";
import { cn } from "@/lib/utils";
import { Author, Box, BoxHeader, Sha, headerLink } from "./bits";
import { CodePanel, splitLines } from "./code-panel";
import { copyText } from "./clone-box";
import { repoKey, useLastCommit } from "./use-repo";
import { useTree } from "./tree-view";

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
    <p className="flex items-center gap-2 px-3.5 py-6 text-[var(--mu)]">
      <Download size={13} strokeWidth={1.5} />
      <span>
        {tooBig ? `This file is too large to show (${formatBytes(size)}).` : "This is a binary file."}{" "}
        <a href={rawUrl(owner, repo, gitRef, path)} download={name} className="text-[var(--lk)]">
          Download raw ({formatBytes(size)})
        </a>
      </span>
    </p>
  );

  let body;
  if (image) {
    body = (
      <div className="flex justify-center bg-[var(--bg)] p-3.5">
        <img src={rawUrl(owner, repo, gitRef, path)} alt={name} className="max-h-[600px] max-w-full" />
      </div>
    );
  } else if (tooBig) body = download;
  else if (content.isLoading) body = <p className="px-3.5 py-3 text-[var(--mu)]">Loading…</p>;
  else if (content.error) body = <p className="px-3.5 py-3 text-[var(--er)]">{content.error.message}</p>;
  else if (content.data?.kind === "binary") body = download;
  else if (content.data?.kind === "text") {
    body =
      md && mode === "preview" ? (
        <Markdown content={content.data.text} className="prose-md px-3 py-2.5 md:px-5 md:pb-4 md:pt-3.5" />
      ) : (
        <CodePanel code={content.data.text} filename={name} cacheKey={`${tree.data.commit}:${path}`} />
      );
  }

  const toggle = (id: "preview" | "code", label: string) => (
    <button type="button" onClick={() => setMode(id)} className={cn(headerLink, mode === id && "font-semibold text-[var(--tx)]")}>
      {label}
    </button>
  );

  return (
    <Box>
      <BoxHeader>
        {top ? (
          <>
            <Author name={top.author.name} className="shrink-0 font-semibold text-[var(--tx)]" />
            <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${top.sha}`} className="min-w-0 truncate text-[var(--tx)] hover:underline">
              {splitMessage(top.message).title}
            </AppLink>
            <span className="ml-auto flex shrink-0 items-center gap-2.5">
              <Sha owner={owner} repo={repo} sha={top.sha} />
              <RelativeTime date={top.committer.date} className="hidden sm:inline" />
            </span>
          </>
        ) : (
          <span>{name}</span>
        )}
      </BoxHeader>
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">{name}</b>
        {lineCount !== null && <span className="hidden sm:inline">{lineCount} lines</span>}
        <span className="hidden sm:inline">· {formatBytes(size)}</span>
        {!image && content.data?.kind === "text" && <span className="hidden sm:inline">· {languageLabel(languageFor(name))}</span>}
        <span className="ml-auto flex shrink-0 gap-2.5">
          {md && content.data?.kind === "text" && (
            <>
              {toggle("preview", "Preview")}
              {toggle("code", "Code")}
            </>
          )}
          <a href={rawUrl(owner, repo, gitRef, path)} className={headerLink}>
            Raw
          </a>
          <AppLink href={`${commitsHref(owner, repo, gitRef)}?path=${encodeURIComponent(path)}`} className={cn(headerLink, "hidden sm:inline")}>
            History
          </AppLink>
          <AppLink href={blobHref(owner, repo, tree.data.commit, path)} className={cn(headerLink, "hidden sm:inline")}>
            Permalink
          </AppLink>
          <button type="button" onClick={() => void copyText(path, "Path copied")} className={cn(headerLink, "hidden md:inline")}>
            Copy path
          </button>
        </span>
      </BoxHeader>
      {body}
    </Box>
  );
}
