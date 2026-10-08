import { createFileRoute } from "@tanstack/react-router";
import { CommitList } from "@/components/repo/commit-list";
import { RefSwitcher } from "@/components/repo/ref-switcher";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { commitsHref } from "@/lib/repo-paths";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/commits/$")({
  validateSearch: (search: Record<string, unknown>): { path?: string } => ({ path: typeof search.path === "string" && search.path ? search.path : undefined }),
  component: CommitsPage,
});

function CommitsPage() {
  const { owner, repo, _splat } = Route.useParams();
  const { path } = Route.useSearch();
  const { data } = useRepo(owner, repo);
  const ref = _splat || data?.default_branch || "";
  if (!ref) return null;
  return (
    <>
      <RepoBar>
        <RefSwitcher owner={owner} repo={repo} current={ref} defaultBranch={data?.default_branch ?? ""} hrefFor={(r) => commitsHref(owner, repo, r)} />
        <h1 className="min-w-0 truncate text-[15px] text-[var(--mu)]">
          {path ? (
            <>
              History for <b className="mono text-[13px] font-semibold text-[var(--tx)]">{path}</b>
            </>
          ) : (
            <b className="font-semibold text-[var(--tx)]">Commits</b>
          )}
        </h1>
      </RepoBar>
      <RepoBody>
        <CommitList owner={owner} repo={repo} gitRef={ref} path={path} />
      </RepoBody>
    </>
  );
}
