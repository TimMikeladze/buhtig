import { createFileRoute } from "@tanstack/react-router";
import { BlobView } from "@/components/repo/blob-view";
import { PathBar, useRefPath } from "@/components/repo/path-bar";
import { RepoBody } from "@/components/repo/repo-bar";
import { WithRepoTree } from "@/components/repo/repo-tree";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/blob/$")({
  component: BlobPage,
});

function BlobPage() {
  const { owner, repo, _splat } = Route.useParams();
  const at = useRefPath(owner, repo, _splat);
  if (!at) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;
  return (
    <>
      <PathBar owner={owner} repo={repo} gitRef={at.ref} path={at.path} kind="blob" />
      <RepoBody>
        <WithRepoTree owner={owner} repo={repo} gitRef={at.ref} path={at.path}>
          <BlobView owner={owner} repo={repo} gitRef={at.ref} path={at.path} />
        </WithRepoTree>
      </RepoBody>
    </>
  );
}
