import { useQueries } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { Box, BoxHeader, Pill, Sha } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { RefTabs } from "@/components/repo/ref-tabs";
import { repoKey, useTags } from "@/components/repo/use-repo";
import { RelativeTime } from "@/components/relative-time";
import { api, repoPath } from "@/lib/api";
import { treeHref } from "@/lib/repo-paths";
import type { Commit } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/tags")({
  component: TagsPage,
});

function TagsPage() {
  const { owner, repo: name } = Route.useParams();
  const tags = useTags(owner, name);
  const list = tags.data ?? [];
  const commits = useQueries({
    queries: list.map((t) => ({
      queryKey: [...repoKey(owner, name), "last-commit", t.name, ""],
      queryFn: async () => (await api.get<Commit[]>(repoPath(owner, name, "/commits"), { query: { sha: t.name, per_page: 1 } }))[0] ?? null,
      staleTime: 60_000,
    })),
  });

  return (
    <>
      <RepoBar>
        <RefTabs owner={owner} repo={name} active="tags" />
        <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases`} className="text-[var(--mu)] hover:text-[var(--tx)]">
          Releases →
        </AppLink>
        {tags.data && <span className="text-[var(--mu)]">{list.length} {list.length === 1 ? "tag" : "tags"}</span>}
      </RepoBar>
      <RepoBody>
        {tags.error ? (
          <p className="py-3 text-[var(--er)]">{tags.error.message}</p>
        ) : !tags.data ? (
          <p className="py-3 text-[var(--mu)]">Loading…</p>
        ) : list.length === 0 ? (
          <p className="py-3 text-[var(--mu)]">No tags yet.</p>
        ) : (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">Tags</b>
            </BoxHeader>
            {list.map((t, i) => {
              const c = commits[i]?.data;
              return (
                <div key={t.name} className="grid h-6 grid-cols-[minmax(0,1fr)_auto_50px] items-center gap-3.5 border-b border-[var(--bd)] px-2.5 whitespace-nowrap last:border-b-0 hover:bg-[var(--hd)] md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_66px]">
                  <span className="flex min-w-0 items-center gap-[5px]">
                    <AppLink href={treeHref(owner, name, t.name)} className="min-w-0 truncate font-semibold text-[var(--ac)]">
                      {t.name}
                    </AppLink>
                    {t.annotated && <Pill>annotated</Pill>}
                  </span>
                  <span className="hidden truncate text-[var(--mu)] md:block">{c ? c.message.split("\n")[0] : ""}</span>
                  <Sha owner={owner} repo={name} sha={t.commit.sha} />
                  <span className="text-right text-[var(--mu)]">{c && <RelativeTime date={c.committer.date} />}</span>
                </div>
              );
            })}
          </Box>
        )}
      </RepoBody>
    </>
  );
}
