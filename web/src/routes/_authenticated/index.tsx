import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, repoPath } from "@/lib/api";
import type { Issue, Org, PullRequest, Repo } from "@/lib/types";
import { AppLink, ownerPath, repoHref } from "@/components/app-link";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { RelativeTime } from "@/components/relative-time";

export const Route = createFileRoute("/_authenticated/")({
  component: Dashboard,
});

/** Repos whose open PRs and issues the dashboard pulls in (one request each). */
const ACTIVITY_REPOS = 20;
const ACTIVITY_ROWS = 10;

interface Activity {
  repo: Repo;
  item: Issue | PullRequest;
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded border border-[var(--bd)] bg-[var(--pn)]">
      <div className="flex items-center justify-between border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[.04em] text-[var(--mu)]">
        <span>{title}</span>
        {count !== undefined && <span className="rounded-full border border-[var(--bd)] px-1.5 text-[10px] font-normal">{count}</span>}
      </div>
      {children}
    </section>
  );
}

const rowClass =
  "flex h-6 items-center justify-between gap-3 border-b border-[var(--bd)] px-2.5 text-xs last:border-b-0 hover:bg-[var(--hd)]";

function Dashboard() {
  const { data: repos, isError: reposError } = useQuery({
    queryKey: ["repos"],
    queryFn: () => api.get<Repo[]>("/user/repos"),
  });

  const { data: orgs, isError: orgsError } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api.get<Org[]>("/orgs"),
  });

  const activityRepos = (repos ?? []).slice(0, ACTIVITY_REPOS);
  const pulls = useQueries({
    queries: activityRepos.map((r) => ({
      queryKey: ["repos", r.owner, r.name, "pulls", { state: "open" }],
      queryFn: () => api.get<PullRequest[]>(repoPath(r.owner, r.name, "/pulls"), { query: { state: "open", per_page: ACTIVITY_ROWS } }),
    })),
  });
  const issues = useQueries({
    queries: activityRepos.map((r) => ({
      queryKey: ["repos", r.owner, r.name, "issues", { state: "open" }],
      queryFn: () => api.get<Issue[]>(repoPath(r.owner, r.name, "/issues"), { query: { state: "open", per_page: ACTIVITY_ROWS } }),
    })),
  });

  const collect = (results: { data?: (Issue | PullRequest)[] }[]): Activity[] =>
    results
      .flatMap((r, i) => (r.data ?? []).map((item) => ({ repo: activityRepos[i]!, item })))
      .sort((a, b) => b.item.updated_at.localeCompare(a.item.updated_at))
      .slice(0, ACTIVITY_ROWS);
  const openPulls = collect(pulls);
  const openIssues = collect(issues);

  const activity = (title: string, rows: Activity[], kind: "pull" | "issues", loading: boolean) => (
    <Section title={title} count={rows.length}>
      {rows.length > 0 ? (
        rows.map(({ repo, item }) => (
          <AppLink
            key={`${repo.id}:${item.number}`}
            href={`${repoHref(repo.owner, repo.name)}/${kind === "pull" ? "pull" : "issues"}/${item.number}`}
            className={rowClass}
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="text-[var(--mu)]">
                {repo.full_name}#{item.number}
              </span>{" "}
              <span className="font-semibold text-[var(--tx)]">{item.title}</span>
            </span>
            <RelativeTime date={item.updated_at} className="whitespace-nowrap text-[var(--mu)]" />
          </AppLink>
        ))
      ) : (
        <p className="px-2.5 py-2 text-xs text-[var(--mu)]">{loading ? "Loading…" : "Nothing open in your repositories."}</p>
      )}
    </Section>
  );

  return (
    <>
      <PageHeader title="Dashboard" description="Your repositories, organizations and open work" />
      <div className="grid gap-3.5 p-3.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          <Section title="Your repositories" count={repos?.length}>
            {reposError ? (
              <p className="px-2.5 py-2 text-xs text-[var(--er)]">Failed to load repositories</p>
            ) : repos && repos.length > 0 ? (
              repos.map((repo) => (
                <AppLink key={repo.id} href={repoHref(repo.owner, repo.name)} className={rowClass}>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-semibold text-[var(--lk)]">{repo.full_name}</span>
                    {repo.description && <span className="text-[var(--mu)]"> {repo.description}</span>}
                  </span>
                  <span className="rounded-full border border-[var(--bd)] px-1.5 text-[10px] text-[var(--mu)]">{repo.visibility}</span>
                  <RelativeTime date={repo.created_at} className="whitespace-nowrap text-[var(--mu)]" />
                </AppLink>
              ))
            ) : repos ? (
              <EmptyState
                title="No repositories yet"
                description="Create a repository to get started"
                action={
                  <Link to="/new" className="text-xs font-semibold text-[var(--lk)]">
                    New repository
                  </Link>
                }
              />
            ) : (
              <p className="px-2.5 py-2 text-xs text-[var(--mu)]">Loading…</p>
            )}
          </Section>

          <Section title="Your organizations" count={orgs?.length}>
            {orgsError ? (
              <p className="px-2.5 py-2 text-xs text-[var(--er)]">Failed to load organizations</p>
            ) : orgs && orgs.length > 0 ? (
              orgs.map((org) => (
                <AppLink key={org.id} href={ownerPath(org.name)} className={rowClass}>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-semibold text-[var(--lk)]">{org.name}</span>
                    {org.description && <span className="text-[var(--mu)]"> {org.description}</span>}
                  </span>
                  <RelativeTime date={org.created_at} className="whitespace-nowrap text-[var(--mu)]" />
                </AppLink>
              ))
            ) : (
              <p className="px-2.5 py-2 text-xs text-[var(--mu)]">
                {orgs ? (
                  <>
                    You're not in an organization.{" "}
                    <Link to="/orgs/new" className="text-[var(--lk)]">
                      Create one
                    </Link>
                  </>
                ) : (
                  "Loading…"
                )}
              </p>
            )}
          </Section>
        </div>

        <div className="space-y-3">
          {activity("Open pull requests", openPulls, "pull", pulls.some((q) => q.isPending))}
          {activity("Open issues", openIssues, "issues", issues.some((q) => q.isPending))}
        </div>
      </div>
    </>
  );
}
