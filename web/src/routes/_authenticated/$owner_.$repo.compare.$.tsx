import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, ArrowLeftRight, CircleAlert, GitPullRequest } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { OpenPullForm } from "@/components/pulls/open-pull-form";
import { usePullList } from "@/components/pulls/use-pulls";
import { CommitGroups } from "@/components/repo/commit-list";
import { DiffViewer } from "@/components/repo/diff-viewer";
import { RefSwitcher } from "@/components/repo/ref-switcher";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { repoKey, useBranches, useRepo } from "@/components/repo/use-repo";
import { api, ApiError, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import { compareHref, parseCompareRange } from "@/lib/pulls";
import { splitMessage } from "@/lib/repo-paths";
import type { Compare } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/compare/$")({
  component: ComparePage,
});

function ComparePage() {
  const { owner, repo: name, _splat } = Route.useParams();
  const range = parseCompareRange(_splat ?? "");
  if (!range) return <NotFound />;
  return <CompareBody owner={owner} name={name} base={range.base} head={range.head} />;
}

function CompareBody({ owner, name, base, head }: { owner: string; name: string; base: string; head: string }) {
  const { data: repo } = useRepo(owner, name);
  const branches = useBranches(owner, name);
  const open = usePullList(owner, name, "open");
  const q = useQuery({
    queryKey: [...repoKey(owner, name), "compare", base, head],
    queryFn: () => api.get<Compare>(repoPath(owner, name, `/compare/${base.split("/").map(encodeURIComponent).join("/")}...${head.split("/").map(encodeURIComponent).join("/")}`)),
    retry: false,
  });

  if (q.error instanceof ApiError && (q.error.isNotFound || q.error.status === 400 || q.error.status === 422)) {
    return (
      <RepoBody className="pt-6">
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--bd2)] px-6 py-12 text-center">
          <CircleAlert size={20} className="text-[var(--er)]" />
          <p className="text-[var(--tx)]">{q.error.message}</p>
          <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/compare`} className="font-medium text-[var(--lk)] hover:underline">
            Pick other branches
          </AppLink>
        </div>
      </RepoBody>
    );
  }

  const isBranch = (n: string) => !!branches.data?.some((b) => b.name === n);
  const existing = open.data?.find((p) => p.head.ref === head && p.base.ref === base);
  const data = q.data;
  const title = data?.commits.length === 1 ? splitMessage(data.commits[0]!.message).title : head.replace(/[-_/]+/g, " ").replace(/^./, (c) => c.toUpperCase());
  const canOpen = canTriage(repo?.permission) && isBranch(base) && isBranch(head) && base !== head && !!data && data.ahead_by > 0 && !existing;
  const defaultBranch = repo?.default_branch ?? "main";

  return (
    <>
      <RepoBar className="pt-6">
        <h1 className="mr-2 text-xl font-semibold tracking-[-0.01em]">Compare changes</h1>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--bd)] bg-[var(--hd)] p-1.5">
          <span className="pl-1.5 text-xs font-medium text-[var(--mu)]">base</span>
          <RefSwitcher owner={owner} repo={name} current={base} defaultBranch={defaultBranch} hrefFor={(r) => compareHref(owner, name, r, head)} />
          <ArrowLeft size={15} className="text-[var(--mu)]" aria-hidden />
          <span className="text-xs font-medium text-[var(--mu)]">compare</span>
          <RefSwitcher owner={owner} repo={name} current={head} defaultBranch={defaultBranch} hrefFor={(r) => compareHref(owner, name, base, r)} />
          <AppLink href={compareHref(owner, name, head, base)} aria-label="Swap base and head" title="Swap base and head" className="inline-flex size-7 items-center justify-center rounded-md text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)]">
            <ArrowLeftRight size={14} />
          </AppLink>
        </div>
        {data && (
          <span className="text-[13px] text-[var(--mu)]">
            {data.status === "identical" ? (
              "These branches are identical."
            ) : (
              <>
                <b className="font-semibold text-[var(--tx)]">{data.ahead_by}</b> ahead · <b className="font-semibold text-[var(--tx)]">{data.behind_by}</b> behind
              </>
            )}
          </span>
        )}
      </RepoBar>
      <RepoBody>
        {q.error ? (
          <p className="text-[var(--er)]">{q.error.message}</p>
        ) : !data ? (
          <p className="text-[var(--mu)]">Loading…</p>
        ) : (
          <>
            {existing && (
              <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--bd)] bg-[var(--pn)] px-4 py-3 text-[13px]">
                <GitPullRequest size={16} className="text-[var(--ok)]" />
                <span className="text-[var(--mu)]">A pull request is already open for these branches:</span>
                <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pull/${existing.number}`} className="font-semibold text-[var(--lk)] hover:underline">
                  #{existing.number} {existing.title}
                </AppLink>
              </div>
            )}
            {canOpen && <OpenPullForm key={`${base}...${head}`} owner={owner} repo={name} base={base} head={head} suggestedTitle={title} />}
            {!canOpen && !existing && data.ahead_by === 0 && (
              <p className="mb-4 rounded-lg border border-dashed border-[var(--bd2)] px-4 py-8 text-center text-[var(--mu)]">
                There isn’t anything to compare: <code>{head}</code> has no commits that <code>{base}</code> lacks.
              </p>
            )}
            {data.commits.length > 0 && (
              <>
                <h2 className="mt-2 mb-3 text-[15px] font-semibold">
                  {data.total_commits} {data.total_commits === 1 ? "commit" : "commits"}
                </h2>
                <CommitGroups owner={owner} repo={name} commits={data.commits} />
              </>
            )}
            <DiffViewer files={data.files} blob={{ owner, repo: name, ref: data.head_commit, base: data.base_commit }} />
          </>
        )}
      </RepoBody>
    </>
  );
}
