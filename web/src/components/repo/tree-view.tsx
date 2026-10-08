import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BookOpen, CornerLeftUp, ExternalLink, FileCode2, FileText, Folder, FolderGit2, History } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { useEffect, useMemo } from "react";
import { AppLink } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { RelativeTime } from "@/components/relative-time";
import { Markdown } from "@/components/markdown";
import { api, ApiError, repoPath } from "@/lib/api";
import { blobHref, encodePath, findReadme, formatBytes, isMarkdown, commitsHref, parentPath, rawPath, rawUrl, sortEntries, splitMessage, treeHref } from "@/lib/repo-paths";
import type { Commit, TreeEntry, TreeResponse } from "@/lib/types";
import { Box, BoxHeader, Sha } from "./bits";
import { repoKey, useLastCommit } from "./use-repo";

/** `GET /repos/:o/:r/tree/<ref>/<path>` (the server resolves refs with slashes itself). */
export function useTree(owner: string, repo: string, ref: string, path: string, enabled = true) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "tree", ref, path],
    queryFn: () => api.get<TreeResponse>(repoPath(owner, repo, `/tree/${encodePath(ref)}${path ? `/${encodePath(path)}` : ""}`)),
    enabled,
    retry: false,
  });
}

const ENTRY_COMMITS = 40;

/** README text for a directory: the raw file, rendered as markdown (or shown as plain text). */
export function Readme({ owner, repo, gitRef, entry }: { owner: string; repo: string; gitRef: string; entry: TreeEntry }) {
  const { data } = useQuery({
    queryKey: [...repoKey(owner, repo), "readme", gitRef, entry.path, entry.sha],
    queryFn: async () => new TextDecoder().decode(await api.bytes(rawPath(owner, repo, gitRef, entry.path))),
    enabled: (entry.size ?? 0) <= 512 * 1024,
  });
  return (
    <Box>
      <BoxHeader className="bg-[var(--pn)]">
        <BookOpen size={15} className="shrink-0 text-[var(--mu)]" />
        <b className="font-semibold text-[var(--tx)]">{entry.name}</b>
        <span className="ml-auto flex gap-1">
          <a href={rawUrl(owner, repo, gitRef, entry.path)} className={toolLink}>
            Raw
          </a>
          <AppLink href={blobHref(owner, repo, gitRef, entry.path)} className={toolLink}>
            <ExternalLink size={13} /> Open
          </AppLink>
        </span>
      </BoxHeader>
      {data === undefined ? (
        <p className="px-6 py-5 text-[var(--mu)]">Loading…</p>
      ) : isMarkdown(entry.name) ? (
        <Markdown content={data} className="prose-md px-4 py-5 md:px-8 md:py-7" />
      ) : (
        <pre className="overflow-x-auto px-4 py-4 text-xs md:px-6">{data}</pre>
      )}
    </Box>
  );
}

/** Small borderless action in a box header (Raw, History, ...). */
export const toolLink = "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]";

/** The newest commit touching a path: avatar, author, message, sha, time and a history link. */
export function LastCommitStrip({ owner, repo, commit, historyHref, fallback }: { owner: string; repo: string; commit: Commit | null | undefined; historyHref?: string; fallback: string }) {
  if (!commit) {
    return (
      <BoxHeader className="bg-[var(--hd)]">
        <span className="text-[var(--mu)]">{commit === null ? fallback : "Loading…"}</span>
      </BoxHeader>
    );
  }
  return (
    <BoxHeader className="min-h-12 gap-2.5 bg-[var(--hd)]">
      <Avatar username={commit.author.name} size={22} />
      <b className="shrink-0 font-semibold text-[var(--tx)]">{commit.author.name}</b>
      <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${commit.sha}`} className="min-w-0 truncate text-[var(--mu)] hover:text-[var(--lk)] hover:underline">
        {splitMessage(commit.message).title}
      </AppLink>
      <span className="ml-auto flex shrink-0 items-center gap-3">
        <Sha owner={owner} repo={repo} sha={commit.sha} className="hidden text-[var(--mu)] sm:inline" />
        <RelativeTime date={commit.committer.date} className="hidden text-xs sm:inline" />
        {historyHref && (
          <AppLink href={historyHref} className={toolLink}>
            <History size={14} /> <span className="hidden sm:inline">History</span>
          </AppLink>
        )}
      </span>
    </BoxHeader>
  );
}

interface TreeViewProps {
  owner: string;
  repo: string;
  gitRef: string;
  path: string;
  /** Render the directory's README under the listing. */
  readme?: boolean;
}

/** Directory listing: header with the newest commit, one 22px row per entry, README below. */
export function TreeView({ owner, repo, gitRef, path, readme = true }: TreeViewProps) {
  const navigate = useNavigate();
  const tree = useTree(owner, repo, gitRef, path);
  const last = useLastCommit(owner, repo, gitRef, path, tree.isSuccess);

  const entries = useMemo(() => (tree.data?.type === "tree" ? sortEntries(tree.data.entries) : []), [tree.data]);
  const commits = useQueries({
    queries: entries.slice(0, ENTRY_COMMITS).map((e) => ({
      queryKey: [...repoKey(owner, repo), "last-commit", gitRef, e.path],
      queryFn: async () => (await api.get<Commit[]>(repoPath(owner, repo, "/commits"), { query: { sha: gitRef, path: e.path, per_page: 1 } }))[0] ?? null,
      staleTime: 60_000,
    })),
  });

  // A file under /tree (or a directory under /blob) is the same address with the other view.
  const isFile = tree.data?.type === "blob";
  useEffect(() => {
    if (isFile) void navigate({ to: blobHref(owner, repo, gitRef, path) as "/", replace: true });
  }, [isFile, navigate, owner, repo, gitRef, path]);

  if (tree.error instanceof ApiError && tree.error.isNotFound) return <NotFound />;
  if (tree.error) return <p className="py-3 text-[var(--er)]">{tree.error.message}</p>;
  if (!tree.data || isFile) return <p className="py-3 text-[var(--mu)]">Loading…</p>;

  const readmeEntry = readme ? findReadme(entries) : undefined;
  const top = last.data;

  return (
    <>
      <Box>
        <LastCommitStrip owner={owner} repo={repo} commit={top} historyHref={commitsHref(owner, repo, gitRef)} fallback={path || gitRef} />
        {path && (
          <AppLink
            href={treeHref(owner, repo, gitRef, parentPath(path))}
            aria-label="Parent directory"
            className="flex h-10 items-center gap-3 border-b border-[var(--bd)] px-4 text-[var(--mu)] hover:bg-[var(--hd)] hover:text-[var(--tx)]"
          >
            <CornerLeftUp size={15} className="shrink-0" />
            <span className="mono">..</span>
          </AppLink>
        )}
        {entries.length === 0 && <p className="px-4 py-6 text-center text-[var(--mu)]">This directory is empty.</p>}
        {entries.map((e, i) => {
          const c = commits[i]?.data;
          const dir = e.type === "tree";
          const href = dir ? treeHref(owner, repo, gitRef, e.path) : e.type === "blob" ? blobHref(owner, repo, gitRef, e.path) : null;
          const Icon = dir ? Folder : e.type === "commit" ? FolderGit2 : /\.(md|mdx|txt|rst)$/i.test(e.name) ? FileText : FileCode2;
          return (
            <div
              key={e.path}
              className="grid h-10 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 border-b border-[var(--bd)] px-4 whitespace-nowrap last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[16px_minmax(140px,1fr)_minmax(0,1.6fr)_88px] lg:grid-cols-[16px_minmax(160px,1fr)_minmax(0,1.6fr)_64px_88px]"
            >
              <Icon size={16} strokeWidth={1.75} className={dir ? "fill-[color-mix(in_srgb,var(--ac)_30%,transparent)] text-[var(--ac)]" : "text-[var(--mu)]"} />
              {href ? (
                <AppLink href={href} className={dir ? "truncate font-medium text-[var(--tx)] hover:text-[var(--lk)] hover:underline" : "truncate text-[var(--tx)] hover:text-[var(--lk)] hover:underline"}>
                  {e.name}
                </AppLink>
              ) : (
                <span className="truncate text-[var(--tx)]">{e.name}</span>
              )}
              <span className="hidden truncate md:block">
                {c && (
                  <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${c.sha}`} className="text-[var(--mu)] hover:text-[var(--lk)] hover:underline">
                    {splitMessage(c.message).title}
                  </AppLink>
                )}
              </span>
              <span className="mono hidden text-right text-xs text-[var(--mu)] lg:block">{dir ? "" : formatBytes(e.size)}</span>
              <span className="text-right text-xs text-[var(--mu)]">{c && <RelativeTime date={c.committer.date} />}</span>
            </div>
          );
        })}
      </Box>
      {readmeEntry && <Readme owner={owner} repo={repo} gitRef={gitRef} entry={readmeEntry} />}
    </>
  );
}
