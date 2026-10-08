import { createFileRoute } from "@tanstack/react-router";
import { usePullCommits } from "@/components/pulls/use-pulls";
import { CommitGroups } from "@/components/repo/commit-list";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pull/$number/commits")({
  component: PullCommitsPage,
});

function PullCommitsPage() {
  const { owner, repo, number } = Route.useParams();
  const { data, error } = usePullCommits(owner, repo, Number(number));

  if (error) return <p className="text-[var(--er)]">{error.message}</p>;
  if (!data) return <p className="text-[var(--mu)]">Loading…</p>;
  if (data.length === 0) return <p className="text-[var(--mu)]">No commits.</p>;

  return <CommitGroups owner={owner} repo={repo} commits={data} />;
}
