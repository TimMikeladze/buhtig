import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { GitBranch, Tag } from "lucide-react";
import { btnGhost } from "@/components/controls";
import { CloneMenu, CopyButton } from "@/components/repo/clone-box";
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
  const push = `git remote add origin ${window.location.origin}/${owner}/${name}.git\ngit push -u origin ${repo.default_branch}`;

  return (
    <>
      <RepoBar>
        {!empty && <RefSwitcher owner={owner} repo={name} current={repo.default_branch} defaultBranch={repo.default_branch} hrefFor={(ref) => treeHref(owner, name, ref)} />}
        {branches.data && tags.data && !empty && (
          <span className="hidden items-center sm:flex">
            <AppLink href={`${base}/branches`} className={btnGhost}>
              <GitBranch />
              <b className="font-semibold text-[var(--tx)]">{branches.data.length}</b> {branches.data.length === 1 ? "branch" : "branches"}
            </AppLink>
            <AppLink href={`${base}/tags`} className={btnGhost}>
              <Tag />
              <b className="font-semibold text-[var(--tx)]">{tags.data.length}</b> {tags.data.length === 1 ? "tag" : "tags"}
            </AppLink>
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          <CloneMenu owner={owner} repo={name} />
        </span>
      </RepoBar>
      <RepoBody>
        {empty ? (
          <div className="rounded-lg border border-dashed border-[var(--bd2)] bg-[var(--pn)] px-6 py-12 text-center">
            <p className="text-[17px] font-semibold text-[var(--tx)]">This repository is empty</p>
            <p className="mt-1 text-[var(--mu)]">Push an existing repository from the command line:</p>
            <div className="relative mx-auto mt-5 w-fit max-w-full text-left">
              <pre className="overflow-x-auto rounded-lg border border-[var(--bd)] bg-[var(--hd)] py-3 pr-12 pl-4 text-[12.5px] leading-relaxed text-[var(--tx)]">{push}</pre>
              <CopyButton text={push} what="Commands copied" label="Copy commands" className="absolute top-2 right-2" />
            </div>
          </div>
        ) : (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_296px]">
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
