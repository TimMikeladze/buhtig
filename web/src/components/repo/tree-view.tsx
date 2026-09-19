import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { File, Folder, FolderGit2 } from "lucide-react";
import { useEffect, useMemo } from "react";
import { AppLink } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { RelativeTime } from "@/components/relative-time";
import { Markdown } from "@/components/markdown";
import { api, ApiError, repoPath } from "@/lib/api";
import { blobHref, encodePath, findReadme, formatBytes, isMarkdown, commitsHref, parentPath, rawPath, rawUrl, sortEntries, splitMessage, treeHref } from "@/lib/repo-paths";
import type { Commit, TreeEntry, TreeResponse } from "@/lib/types";
import { Author, Box, BoxHeader, Sha, headerLink } from "./bits";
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
      <BoxHeader>
        <b className="font-semibold text-[var(--tx)]">{entry.name}</b>
        <span className="ml-auto flex gap-2.5">
          <a href={rawUrl(owner, repo, gitRef, entry.path)} className={headerLink}>
            raw
          </a>
          <AppLink href={blobHref(owner, repo, gitRef, entry.path)} className={headerLink}>
            open
          </AppLink>
        </span>
      </BoxHeader>
      {data === undefined ? (
        <p className="px-3.5 py-3 text-[var(--mu)]">Loading…</p>
      ) : isMarkdown(entry.name) ? (
        <Markdown content={data} className="prose-md px-3 py-2.5 md:px-5 md:pb-4 md:pt-3.5" />
      ) : (
        <pre className="overflow-x-auto px-3 py-2.5 text-xs">{data}</pre>
      )}
    </Box>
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
                <AppLink href={commitsHref(owner, repo, gitRef)} className={headerLink}>
                  history
                </AppLink>
              </span>
            </>
          ) : (
            <span>{path || gitRef}</span>
          )}
        </BoxHeader>
        {path && (
          <AppLink
            href={treeHref(owner, repo, gitRef, parentPath(path))}
            className="flex h-[22px] items-center gap-2 border-b border-[var(--bd)] px-2.5 text-[var(--lk)] hover:bg-[var(--hd)]"
          >
            <span className="w-4 shrink-0" />
            ..
          </AppLink>
        )}
        {entries.length === 0 && <p className="px-2.5 py-2 text-[var(--mu)]">This directory is empty.</p>}
        {entries.map((e, i) => {
          const c = commits[i]?.data;
          const dir = e.type === "tree";
          const href = dir ? treeHref(owner, repo, gitRef, e.path) : e.type === "blob" ? blobHref(owner, repo, gitRef, e.path) : null;
          const Icon = dir ? Folder : e.type === "commit" ? FolderGit2 : File;
          return (
            <div
              key={e.path}
              className="grid h-[22px] grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--bd)] px-2.5 whitespace-nowrap last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[16px_220px_minmax(0,1fr)_60px_64px_78px]"
            >
              <Icon size={13} strokeWidth={1.5} className={dir ? "fill-current text-[var(--ac)]" : "text-[var(--mu)]"} />
              {href ? (
                <AppLink href={href} className={dir ? "truncate font-semibold text-[var(--lk)]" : "truncate text-[var(--tx)] hover:underline"}>
                  {e.name}
                </AppLink>
              ) : (
                <span className="truncate text-[var(--tx)]">{e.name}</span>
              )}
              <span className="hidden truncate text-[var(--mu)] md:block">{c ? splitMessage(c.message).title : ""}</span>
              <span className="hidden text-right text-[var(--mu)] md:block">{dir ? "—" : formatBytes(e.size)}</span>
              <span className="hidden md:block">{c && <Sha owner={owner} repo={repo} sha={c.sha} />}</span>
              <span className="text-right text-[var(--mu)]">{c && <RelativeTime date={c.committer.date} />}</span>
            </div>
          );
        })}
      </Box>
      {readmeEntry && <Readme owner={owner} repo={repo} gitRef={gitRef} entry={readmeEntry} />}
    </>
  );
}
