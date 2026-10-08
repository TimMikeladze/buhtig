import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { FileCode2, GitCommitHorizontal } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { btn } from "@/components/controls";
import { CopyButton } from "@/components/repo/clone-box";
import { DiffViewer } from "@/components/repo/diff-viewer";
import { RepoBody } from "@/components/repo/repo-bar";
import { repoKey } from "@/components/repo/use-repo";
import { NotFound } from "@/components/not-found";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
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
    <RepoBody className="pt-6">
      <CollapsibleHeader
        className="mb-6"
        compact={
          <CompactBar
            actions={
              <AppLink href={treeHref(owner, repo, data.sha)} className={btn}>
                <FileCode2 /> <span className="hidden sm:inline">Browse files</span>
              </AppLink>
            }
          >
            <GitCommitHorizontal size={16} className="shrink-0 text-[var(--mu)]" />
            <CompactTitle>{title}</CompactTitle>
            <code className="hidden shrink-0 text-xs text-[var(--ac)] sm:inline">{shortSha(data.sha)}</code>
          </CompactBar>
        }
      >
      <div className="overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
        <div className="flex flex-wrap items-start gap-3 px-5 pt-4 pb-3">
          <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">{title}</h1>
          <AppLink href={treeHref(owner, repo, data.sha)} className={btn}>
            <FileCode2 /> Browse files
          </AppLink>
          {body && <pre className="w-full font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--mu)]">{body}</pre>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--bd)] bg-[var(--hd)] px-5 py-2.5 text-[13px] text-[var(--mu)]">
          <span className="flex items-center gap-2">
            <Avatar username={data.author.name} size={20} />
            <b className="font-semibold text-[var(--tx)]">{data.author.name}</b> committed <RelativeTime date={data.committer.date} />
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
            {data.parents.map((p) => (
              <span key={p} className="flex items-center gap-1.5">
                {data.parents.length > 1 ? "parent" : "1 parent"}
                <AppLink href={commitHref(owner, repo, p)} className="mono text-xs text-[var(--lk)] hover:underline">
                  {shortSha(p)}
                </AppLink>
              </span>
            ))}
            <span className="flex items-center gap-1">
              <GitCommitHorizontal size={15} />
              commit <code className="text-xs text-[var(--tx)]">{shortSha(data.sha)}</code>
              <CopyButton text={data.sha} what="Commit SHA copied" label="Copy full SHA" className="size-6" />
            </span>
          </span>
        </div>
      </div>
      </CollapsibleHeader>
      <DiffViewer files={data.files} blob={{ owner, repo, ref: data.sha, base: data.parents[0] }} />
    </RepoBody>
  );
}
