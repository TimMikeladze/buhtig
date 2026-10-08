import { useInfiniteQuery } from "@tanstack/react-query";
import { FileCode2, GitCommitHorizontal } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btn, btnSm } from "@/components/controls";
import { RelativeTime } from "@/components/relative-time";
import { api, repoPath } from "@/lib/api";
import { commitHref, groupByDay, shortSha, splitMessage, treeHref } from "@/lib/repo-paths";
import type { Commit } from "@/lib/types";
import { CopyButton } from "./clone-box";
import { repoKey } from "./use-repo";

const PER_PAGE = 30;

/** One commit: avatar, title and who/when, then the short sha, copy and browse-at-commit. */
export function CommitRow({ owner, repo, commit: c }: { owner: string; repo: string; commit: Pick<Commit, "sha" | "message" | "author" | "committer"> }) {
  const { title, body } = splitMessage(c.message);
  return (
    <div className="flex items-center gap-3 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
      <Avatar username={c.author.name} size={24} className="hidden sm:inline-flex" />
      <div className="min-w-0 flex-1">
        <AppLink href={commitHref(owner, repo, c.sha)} title={body || undefined} className="block truncate text-[14px] font-semibold text-[var(--tx)] hover:text-[var(--lk)] hover:underline">
          {title}
        </AppLink>
        <p className="truncate text-xs text-[var(--mu)]">
          <b className="font-medium text-[var(--tx)]">{c.author.name}</b> committed <RelativeTime date={c.committer.date} />
        </p>
      </div>
      <span className="flex shrink-0 items-center gap-1">
        <AppLink href={commitHref(owner, repo, c.sha)} className={`${btnSm} mono h-7 px-2 text-xs`} title="View commit">
          {shortSha(c.sha)}
        </AppLink>
        <CopyButton text={c.sha} what="Commit SHA copied" label="Copy full SHA" className="hidden sm:inline-flex" />
        <AppLink href={treeHref(owner, repo, c.sha)} title="Browse the repository at this commit" aria-label="Browse files at this commit" className="hidden size-7 items-center justify-center rounded-md text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)] sm:inline-flex">
          <FileCode2 size={14} />
        </AppLink>
      </span>
    </div>
  );
}

/** Commits grouped by day: a "Commits on …" line, then a box of rows. */
export function CommitGroups({ owner, repo, commits }: { owner: string; repo: string; commits: Pick<Commit, "sha" | "message" | "author" | "committer">[] }) {
  return (
    <div className="relative">
      {groupByDay(commits, (c) => c.committer.date).map(([day, rows]) => (
        <section key={day} className="mb-5">
          <h3 className="mb-2 flex items-center gap-2 text-[13px] text-[var(--mu)]">
            <GitCommitHorizontal size={16} className="shrink-0" />
            Commits on {day}
          </h3>
          <div className="overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
            {rows.map((c) => (
              <CommitRow key={c.sha} owner={owner} repo={repo} commit={c} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** History of `gitRef` (optionally one path), grouped by day, loading more on demand. */
export function CommitList({ owner, repo, gitRef, path }: { owner: string; repo: string; gitRef: string; path?: string }) {
  const q = useInfiniteQuery({
    queryKey: [...repoKey(owner, repo), "commits", gitRef, path ?? ""],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.page<Commit>(repoPath(owner, repo, "/commits"), { query: { sha: gitRef, path, page: pageParam, per_page: PER_PAGE } }),
    getNextPageParam: (last) => last.nextPage,
    retry: false,
  });

  if (q.error) return <p className="py-3 text-[var(--er)]">{q.error.message}</p>;
  if (!q.data) return <p className="py-3 text-[var(--mu)]">Loading…</p>;

  const commits = q.data.pages.flatMap((p) => p.items);
  if (commits.length === 0) return <p className="rounded-lg border border-dashed border-[var(--bd2)] px-4 py-10 text-center text-[var(--mu)]">No commits{path ? ` touch ${path}` : ""}.</p>;

  return (
    <>
      <CommitGroups owner={owner} repo={repo} commits={commits} />
      {q.hasNextPage && (
        <div className="text-center">
          <button type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} className={btn}>
            {q.isFetchingNextPage ? "Loading…" : "Older commits"}
          </button>
        </div>
      )}
    </>
  );
}
