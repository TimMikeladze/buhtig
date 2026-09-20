import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeftRight } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { OpenPullForm } from "@/components/pulls/open-pull-form";
import { usePullList } from "@/components/pulls/use-pulls";
import { RelativeTime } from "@/components/relative-time";
import { Author, Box, BoxHeader, Sha } from "@/components/repo/bits";
import { DiffViewer } from "@/components/repo/diff-viewer";
import { RefSwitcher } from "@/components/repo/ref-switcher";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { repoKey, useBranches, useRepo } from "@/components/repo/use-repo";
import { api, ApiError, repoPath } from "@/lib/api";
import { canTriage } from "@/lib/issues";
import { compareHref, parseCompareRange } from "@/lib/pulls";
import { commitHref, splitMessage } from "@/lib/repo-paths";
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
      <RepoBody className="pt-3">
        <p className="text-[var(--er)]">{q.error.message}</p>
        <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/compare`} className="text-[var(--lk)]">
          Pick other branches
        </AppLink>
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
      <RepoBar>
        <span className="text-[var(--mu)]">base</span>
        <RefSwitcher owner={owner} repo={name} current={base} defaultBranch={defaultBranch} hrefFor={(r) => compareHref(owner, name, r, head)} />
        <AppLink href={compareHref(owner, name, head, base)} aria-label="Swap base and head" title="Swap base and head" className="inline-flex size-[22px] items-center justify-center rounded-[3px] text-[var(--mu)] hover:bg-[var(--hd)] hover:text-[var(--tx)]">
          <ArrowLeftRight size={13} strokeWidth={1.5} />
        </AppLink>
        <span className="text-[var(--mu)]">compare</span>
        <RefSwitcher owner={owner} repo={name} current={head} defaultBranch={defaultBranch} hrefFor={(r) => compareHref(owner, name, base, r)} />
        {data && (
          <span className="text-[var(--mu)]">
            {data.status === "identical" ? "identical" : `${data.ahead_by} ahead, ${data.behind_by} behind`}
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
              <Box>
                <BoxHeader className="text-[var(--tx)]">
                  An open pull request already exists for these branches:
                  <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pull/${existing.number}`} className="font-semibold text-[var(--lk)]">
                    #{existing.number} {existing.title}
                  </AppLink>
                </BoxHeader>
              </Box>
            )}
            {canOpen && <OpenPullForm key={`${base}...${head}`} owner={owner} repo={name} base={base} head={head} suggestedTitle={title} />}
            {!canOpen && !existing && data.ahead_by === 0 && <p className="mb-3 text-[var(--mu)]">There is nothing to compare: {head} has no commits that {base} lacks.</p>}
            {data.commits.length > 0 && (
              <Box>
                <BoxHeader>
                  <b className="font-semibold text-[var(--tx)]">
                    {data.total_commits} {data.total_commits === 1 ? "commit" : "commits"}
                  </b>
                </BoxHeader>
                {data.commits.map((c) => (
                  <div key={c.sha} className="grid h-6 grid-cols-[minmax(0,1fr)_auto_50px] items-center gap-3.5 border-b border-[var(--bd)] px-2.5 whitespace-nowrap last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[minmax(0,1fr)_auto_auto_66px]">
                    <AppLink href={commitHref(owner, name, c.sha)} className="truncate text-[var(--tx)] hover:underline">
                      {splitMessage(c.message).title}
                    </AppLink>
                    <Author name={c.author.name} className="hidden max-w-[140px] md:inline-flex" />
                    <Sha owner={owner} repo={name} sha={c.sha} />
                    <RelativeTime date={c.committer.date} className="text-right text-[var(--mu)]" />
                  </div>
                ))}
              </Box>
            )}
            <DiffViewer files={data.files} blob={{ owner, repo: name, ref: data.head_commit, base: data.base_commit }} />
          </>
        )}
      </RepoBody>
    </>
  );
}
