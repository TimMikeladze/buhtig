import { useQueries, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { GitBranch, Shield } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Box, BoxHeader, Pill, Sha } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { repoKey, useBranches, useRepo } from "@/components/repo/use-repo";
import { RefTabs } from "@/components/repo/ref-tabs";
import { RelativeTime } from "@/components/relative-time";
import { api, repoPath } from "@/lib/api";
import { matchesBranch, treeHref } from "@/lib/repo-paths";
import type { BranchProtection, Commit } from "@/lib/types";

const ROW =
  "grid h-11 grid-cols-[minmax(0,1fr)_auto_72px] items-center gap-4 border-b border-[var(--bd)] px-4 whitespace-nowrap last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto_84px]";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/branches")({
  component: BranchesPage,
});

function BranchesPage() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  const branches = useBranches(owner, name);
  const isAdmin = repo?.permission === "admin";
  // Protections are an admin-only listing: readers and writers simply don't see the badge.
  const protections = useQuery({
    queryKey: [...repoKey(owner, name), "branch-protections"],
    queryFn: () => api.get<BranchProtection[]>(repoPath(owner, name, "/branch-protections"), { query: { per_page: 100 } }),
    enabled: isAdmin,
    retry: false,
  });
  const list = branches.data ?? [];
  const commits = useQueries({
    queries: list.map((b) => ({
      queryKey: [...repoKey(owner, name), "last-commit", b.name, ""],
      queryFn: async () => (await api.get<Commit[]>(repoPath(owner, name, "/commits"), { query: { sha: b.name, per_page: 1 } }))[0] ?? null,
      staleTime: 60_000,
    })),
  });

  return (
    <>
      <RepoBar>
        <RefTabs owner={owner} repo={name} active="branches" />

      </RepoBar>
      <RepoBody>
        {branches.error ? (
          <p className="py-3 text-[var(--er)]">{branches.error.message}</p>
        ) : !branches.data ? (
          <p className="py-3 text-[var(--mu)]">Loading…</p>
        ) : list.length === 0 ? (
          <Box>
            <EmptyState icon={GitBranch} title="No branches yet" description="Push a branch and it shows up here." />
          </Box>
        ) : (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">
                {list.length} {list.length === 1 ? "branch" : "branches"}
              </b>
            </BoxHeader>
            {list.map((b, i) => {
              const c = commits[i]?.data;
              const protectedBy = protections.data?.some((p) => matchesBranch(p.pattern, b.name));
              return (
                <div key={b.name} className={ROW}>
                  <span className="flex min-w-0 items-center gap-2">
                    <GitBranch size={15} className={b.default ? "shrink-0 text-[var(--ok)]" : "shrink-0 text-[var(--mu)]"} />
                    <AppLink href={treeHref(owner, name, b.name)} className="mono min-w-[4ch] truncate text-[13px] font-medium text-[var(--lk)] hover:underline">
                      {b.name}
                    </AppLink>
                    {b.default && <Pill className="shrink-0 border-[color-mix(in_srgb,var(--ok)_45%,transparent)] text-[var(--ok)]">Default</Pill>}
                    {protectedBy && (
                      <Pill className="hidden shrink-0 gap-1 sm:inline-flex">
                        <Shield size={11} /> Protected
                      </Pill>
                    )}
                  </span>
                  <span className="hidden truncate text-[var(--mu)] md:block">{c ? c.message.split("\n")[0] : ""}</span>
                  <Sha owner={owner} repo={name} sha={b.commit.sha} />
                  <span className="text-right text-xs text-[var(--mu)]">{c && <RelativeTime date={c.committer.date} />}</span>
                </div>
              );
            })}
          </Box>
        )}
      </RepoBody>
    </>
  );
}
