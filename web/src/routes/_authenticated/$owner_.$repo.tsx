import { createFileRoute, Outlet } from "@tanstack/react-router";
import { NotFound } from "@/components/not-found";
import { RepoHeader } from "@/components/repo/repo-header";
import { useRepo } from "@/components/repo/use-repo";
import { ApiError } from "@/lib/api";

export const Route = createFileRoute("/_authenticated/$owner_/$repo")({
  component: RepoLayout,
});

/** Everything under `/:owner/:repo`: the repo header and tabs around each screen. A repo the caller can't read is a 404. */
function RepoLayout() {
  const { owner, repo } = Route.useParams();
  const { data, error } = useRepo(owner, repo);

  if (error instanceof ApiError && error.isNotFound) return <NotFound />;
  if (error) return <p className="p-3.5 text-[var(--er)]">{error.message}</p>;
  if (!data) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;

  return (
    <>
      <RepoHeader repo={data} />
      <Outlet />
    </>
  );
}
