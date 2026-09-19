import { createFileRoute } from "@tanstack/react-router";
import { PathBar, useRefPath } from "@/components/repo/path-bar";
import { RepoBody } from "@/components/repo/repo-bar";
import { TreeView } from "@/components/repo/tree-view";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/tree/$")({
  component: TreePage,
});

function TreePage() {
  const { owner, repo, _splat } = Route.useParams();
  const at = useRefPath(owner, repo, _splat);
  if (!at) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;
  return (
    <>
      <PathBar owner={owner} repo={repo} gitRef={at.ref} path={at.path} kind="tree" />
      <RepoBody>
        <TreeView owner={owner} repo={repo} gitRef={at.ref} path={at.path} readme />
      </RepoBody>
    </>
  );
}
