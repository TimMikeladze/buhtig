import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { usePullCommits } from "@/components/pulls/use-pulls";
import { RelativeTime } from "@/components/relative-time";
import { Author, Box, BoxHeader, Sha } from "@/components/repo/bits";
import { commitHref, groupByDay, splitMessage } from "@/lib/repo-paths";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pull/$number/commits")({
  component: PullCommitsPage,
});

function PullCommitsPage() {
  const { owner, repo, number } = Route.useParams();
  const { data, error } = usePullCommits(owner, repo, Number(number));

  if (error) return <p className="text-[var(--er)]">{error.message}</p>;
  if (!data) return <p className="text-[var(--mu)]">Loading…</p>;
  if (data.length === 0) return <p className="text-[var(--mu)]">No commits.</p>;

  return (
    <Box>
      {groupByDay(data, (c) => c.committer.date).map(([day, rows]) => (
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
  );
}
