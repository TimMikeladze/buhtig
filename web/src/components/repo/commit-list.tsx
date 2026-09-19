import { useInfiniteQuery } from "@tanstack/react-query";
import { AppLink } from "@/components/app-link";
import { RelativeTime } from "@/components/relative-time";
import { api, repoPath } from "@/lib/api";
import { commitHref, groupByDay, splitMessage } from "@/lib/repo-paths";
import type { Commit } from "@/lib/types";
import { Author, Box, BoxHeader, Sha } from "./bits";
import { repoKey } from "./use-repo";

const PER_PAGE = 30;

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
  if (commits.length === 0) return <p className="py-3 text-[var(--mu)]">No commits{path ? ` touch ${path}` : ""}.</p>;

  return (
    <>
      <Box>
        {groupByDay(commits, (c) => c.committer.date).map(([day, rows]) => (
          <div key={day}>
            <BoxHeader className="border-t border-[var(--bd)] first:border-t-0">
              <b className="font-semibold text-[var(--tx)]">{day}</b>
            </BoxHeader>
            {rows.map((c) => (
              <div key={c.sha} className="grid h-6 grid-cols-[minmax(0,1fr)_auto_50px] items-center gap-3.5 border-b border-[var(--bd)] px-2.5 whitespace-nowrap last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[minmax(0,1fr)_auto_auto_66px]">
                <AppLink href={commitHref(owner, repo, c.sha)} className="truncate text-[var(--tx)] hover:underline">
                  {splitMessage(c.message).title}
                </AppLink>
                <Author name={c.author.name} className="hidden max-w-[140px] md:inline-flex" />
                <Sha owner={owner} repo={repo} sha={c.sha} />
                <RelativeTime date={c.committer.date} className="text-right text-[var(--mu)]" />
              </div>
            ))}
          </div>
        ))}
      </Box>
      {q.hasNextPage && (
        <div className="text-center">
          <button
            type="button"
            disabled={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
            className="h-[22px] rounded-[3px] border border-[var(--bd)] bg-[var(--pn)] px-2 text-[var(--tx)] hover:bg-[var(--hd)] disabled:opacity-50"
          >
            {q.isFetchingNextPage ? "Loading…" : "Older commits"}
          </button>
        </div>
      )}
    </>
  );
}
