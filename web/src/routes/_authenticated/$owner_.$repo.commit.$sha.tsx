import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { Author, Box, BoxHeader } from "@/components/repo/bits";
import { DiffViewer } from "@/components/repo/diff-viewer";
import { RepoBody } from "@/components/repo/repo-bar";
import { repoKey } from "@/components/repo/use-repo";
import { NotFound } from "@/components/not-found";
import { RelativeTime } from "@/components/relative-time";
import { api, ApiError, repoPath } from "@/lib/api";
import { commitHref, shortSha, splitMessage, treeHref } from "@/lib/repo-paths";
import type { CommitDetail } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/commit/$sha")({
  component: CommitPage,
});

function CommitPage() {
  const { owner, repo, sha } = Route.useParams();
  const { data, error } = useQuery({
    queryKey: [...repoKey(owner, repo), "commit", sha],
    queryFn: () => api.get<CommitDetail>(repoPath(owner, repo, `/commits/${encodeURIComponent(sha)}`)),
    retry: false,
  });

  if (error instanceof ApiError && error.isNotFound) return <NotFound />;
  if (error) return <p className="p-3.5 text-[var(--er)]">{error.message}</p>;
  if (!data) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;

  const { title, body } = splitMessage(data.message);
  return (
    <RepoBody className="pt-2.5">
      <Box>
        <BoxHeader className="block whitespace-normal">
          <b className="block text-[13px] font-semibold text-[var(--tx)] md:text-[13px]">{title}</b>
          {body && <pre className="my-1 whitespace-pre-wrap font-[inherit] text-[var(--tx)]">{body}</pre>}
          <div className="flex flex-wrap items-center gap-x-1.5">
            <Author name={data.author.name} />
            <span>· <RelativeTime date={data.committer.date} /></span>
            <span>· <span className="text-[var(--ac)]">{shortSha(data.sha)}</span></span>
            {data.parents.map((p) => (
              <span key={p}>
                · parent{" "}
                <AppLink href={commitHref(owner, repo, p)} className="text-[var(--lk)]">
                  {shortSha(p)}
                </AppLink>
              </span>
            ))}
            <span>
              · <span className="text-[var(--ok)]">+{data.stats.additions}</span> <span className="text-[var(--er)]">-{data.stats.deletions}</span> in {data.files.length} {data.files.length === 1 ? "file" : "files"}
            </span>
            <AppLink href={treeHref(owner, repo, data.sha)} className="ml-auto text-[var(--mu)] hover:text-[var(--tx)]">
              browse files
            </AppLink>
          </div>
        </BoxHeader>
      </Box>
      <DiffViewer files={data.files} blob={{ owner, repo, ref: data.sha, base: data.parents[0] }} />
    </RepoBody>
  );
}
