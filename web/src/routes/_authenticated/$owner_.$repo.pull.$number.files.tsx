import { createFileRoute } from "@tanstack/react-router";
import { DiffViewer } from "@/components/repo/diff-viewer";
import { ReviewBox } from "@/components/pulls/review-box";
import { usePull, usePullFiles } from "@/components/pulls/use-pulls";
import { useRepo } from "@/components/repo/use-repo";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pull/$number/files")({
  component: PullFilesPage,
});

function PullFilesPage() {
  const { owner, repo, number: raw } = Route.useParams();
  const number = Number(raw);
  const { user } = Route.useRouteContext();
  const { data: r } = useRepo(owner, repo);
  const pull = usePull(owner, repo, number);
  const files = usePullFiles(owner, repo, number);

  if (files.error) return <p className="text-[var(--er)]">{files.error.message}</p>;
  if (!files.data || !pull.data) return <p className="text-[var(--mu)]">Loading…</p>;

  const pr = pull.data;
  return (
    <>
      <DiffViewer files={files.data} blob={{ owner, repo, ref: pr.merged && pr.merge_commit_sha ? pr.merge_commit_sha : pr.head.sha, base: pr.base.sha }} />
      {pr.state === "open" && <ReviewBox owner={owner} repo={repo} number={number} permission={r?.permission} isAuthor={pr.user.username === user.username} />}
    </>
  );
}
