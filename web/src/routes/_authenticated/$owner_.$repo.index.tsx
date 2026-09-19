import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { CloneBox } from "@/components/repo/clone-box";
import { RefSwitcher } from "@/components/repo/ref-switcher";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { RepoSidebar } from "@/components/repo/repo-sidebar";
import { TreeView } from "@/components/repo/tree-view";
import { useBranches, useRepo, useTags } from "@/components/repo/use-repo";
import { treeHref } from "@/lib/repo-paths";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/")({
  component: RepoHome,
});

function RepoHome() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  const branches = useBranches(owner, name);
  const tags = useTags(owner, name);
  if (!repo) return null;

  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const empty = branches.isSuccess && branches.data.length === 0;

  return (
    <>
      <RepoBar>
        {!empty && <RefSwitcher owner={owner} repo={name} current={repo.default_branch} defaultBranch={repo.default_branch} hrefFor={(ref) => treeHref(owner, name, ref)} />}
        <span className="text-[var(--mu)]">
          <b className="font-semibold text-[var(--tx)]">{name}</b> /
        </span>
        {branches.data && tags.data && (
          <span className="hidden text-[var(--mu)] sm:inline">
            ·{" "}
            <AppLink href={`${base}/branches`} className="text-[var(--lk)]">
              {branches.data.length} {branches.data.length === 1 ? "branch" : "branches"}
            </AppLink>{" "}
            ·{" "}
            <AppLink href={`${base}/tags`} className="text-[var(--lk)]">
              {tags.data.length} {tags.data.length === 1 ? "tag" : "tags"}
            </AppLink>
          </span>
        )}
        <CloneBox owner={owner} repo={name} className="w-full sm:ml-auto sm:w-[420px]" />
      </RepoBar>
      <RepoBody>
        {empty ? (
          <div className="rounded border border-[var(--bd)] bg-[var(--pn)] px-3.5 py-6 text-center text-[var(--mu)]">
            <p className="mb-1 font-semibold text-[var(--tx)]">This repository is empty</p>
            <p>Push a branch to get started:</p>
            <pre className="mx-auto mt-2 w-fit max-w-full overflow-x-auto rounded-[3px] border border-[var(--bd)] bg-[var(--hd)] px-2.5 py-2 text-left text-[var(--tx)]">
              {`git remote add origin ${window.location.origin}/${owner}/${name}.git\ngit push -u origin ${repo.default_branch}`}
            </pre>
          </div>
        ) : (
          <div className="grid gap-3.5 lg:grid-cols-[minmax(0,1fr)_280px]">
            <div className="min-w-0">
              <TreeView owner={owner} repo={name} gitRef={repo.default_branch} path="" />
            </div>
            <aside className="min-w-0">
              <RepoSidebar repo={repo} />
            </aside>
          </div>
        )}
      </RepoBody>
    </>
  );
}
