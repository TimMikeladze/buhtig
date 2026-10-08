import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { BookMarked, Building2, CircleDot, GitPullRequest, Plus, Search } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { api, repoPath } from "@/lib/api";
import type { Issue, Org, PullRequest, Repo } from "@/lib/types";
import { AppLink, ownerPath, repoHref } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { btn, btnPrimary, input } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { repoIcon } from "@/components/org/repo-card";
import { RelativeTime } from "@/components/relative-time";
import { container } from "@/components/repo/repo-bar";
import { StateIcon } from "@/components/state-icon";
import { cn } from "@/lib/utils";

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

function greeting(now: Date): string {
  const h = now.getHours();
  if (h < 5) return "Good evening";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

/** A dashboard panel: title row with an icon and count, then rows. */
function Panel({ title, icon: Icon, count, actions, children }: { title: string; icon: LucideIcon; count?: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]">
      <header className="flex min-h-11 items-center gap-2 border-b border-[var(--bd)] px-4 py-2">
        <Icon size={15} className="text-[var(--mu)]" aria-hidden />
        <h2 className="text-[14px] font-semibold text-[var(--tx)]">{title}</h2>
        {count !== undefined && <span className="rounded-full bg-[var(--hv)] px-1.5 text-[11px] font-medium leading-[18px] text-[var(--mu)]">{count}</span>}
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

const muted = "px-4 py-3 text-[13px] text-[var(--mu)]";

/** Opens the shell's command palette, which listens for ⌘K / Ctrl-K on the window. */
const openPalette = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, metaKey: true }));

function Dashboard() {
  const { user } = Route.useRouteContext();
  const [filter, setFilter] = useState("");
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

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
  const pullsLoading = !repos || pulls.some((q) => q.isPending);
  const issuesLoading = !repos || issues.some((q) => q.isPending);

  const q = filter.trim().toLowerCase();
  const shownRepos = (repos ?? []).filter((r) => !q || r.full_name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));

  const now = new Date();

  const activity = (title: string, icon: LucideIcon, rows: Activity[], kind: "pull" | "issues", loading: boolean) => (
    <Panel title={title} icon={icon} count={loading ? undefined : rows.length}>
      {rows.length > 0 ? (
        <ul>
          {rows.map(({ repo, item }) => {
            const pr = kind === "pull" ? (item as PullRequest) : null;
            return (
              <li key={`${repo.id}:${item.number}`} className="border-b border-[var(--bd)] last:border-b-0">
                <AppLink
                  href={`${repoHref(repo.owner, repo.name)}/${kind === "pull" ? "pull" : "issues"}/${item.number}`}
                  className="flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--hd)]"
                >
                  <StateIcon kind={pr ? (pr.draft ? "pr-draft" : "pr-open") : "issue-open"} className="mt-0.5" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-[var(--tx)]">{item.title}</span>
                    <span className="mt-0.5 block truncate text-xs text-[var(--mu)]">
                      {repo.full_name} <span className="mono">#{item.number}</span> · opened by {item.user.username}
                      {pr && pr.approvals > 0 && <span className="text-[var(--ok)]"> · {pr.approvals} approved</span>}
                    </span>
                  </span>
                  <RelativeTime date={item.updated_at} className="mt-0.5 shrink-0 text-xs text-[var(--mu)]" />
                </AppLink>
              </li>
            );
          })}
        </ul>
      ) : loading ? (
        <p className={muted}>Loading…</p>
      ) : (
        <EmptyState icon={icon} title={kind === "pull" ? "No open pull requests" : "No open issues"} description="Nothing is waiting in your repositories." />
      )}
    </Panel>
  );

  return (
    <>
      <div className="border-b border-[var(--bd)] bg-[var(--pn)]">
        <div className={cn(container, "flex flex-wrap items-end justify-between gap-5 py-8")}>
          <div className="flex items-center gap-4">
            <Avatar username={user.username} size={52} />
            <div>
              <p className="text-[13px] text-[var(--mu)]">{now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</p>
              <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--tx)]">
                {greeting(now)}, {user.username}
              </h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btn} onClick={openPalette}>
              <Search /> Jump to…
              <span className="ml-1 hidden gap-0.5 sm:inline-flex">
                <kbd>{isMac ? "⌘" : "Ctrl"}</kbd>
                <kbd>K</kbd>
              </span>
            </button>
            <Link to="/orgs/new" className={btn}>
              <Building2 /> New organization
            </Link>
            <Link to="/new" className={btnPrimary}>
              <Plus /> New repository
            </Link>
          </div>
        </div>
      </div>

      <div className={cn(container, "grid gap-6 py-6 lg:grid-cols-[minmax(0,1fr)_360px]")}>
        <div className="min-w-0 space-y-6">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Open pull requests" short="PRs" value={pullsLoading ? undefined : openPulls.length} icon={GitPullRequest} />
            <Stat label="Open issues" short="Issues" value={issuesLoading ? undefined : openIssues.length} icon={CircleDot} />
            <Stat label="Repositories" short="Repos" value={repos?.length} icon={BookMarked} />
          </div>
          {activity("Pull requests", GitPullRequest, openPulls, "pull", pullsLoading)}
          {activity("Issues", CircleDot, openIssues, "issues", issuesLoading)}
        </div>

        <aside className="min-w-0 space-y-6">
          <Panel
            title="Repositories"
            icon={BookMarked}
            count={repos?.length}
            actions={
              <Link to="/new" className="inline-flex size-7 items-center justify-center rounded-md text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)]" aria-label="New repository" title="New repository">
                <Plus size={15} />
              </Link>
            }
          >
            {repos && repos.length > 4 && (
              <div className="border-b border-[var(--bd)] px-3 py-2">
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a repository…" aria-label="Find a repository" className={input} />
              </div>
            )}
            {reposError ? (
              <p className="px-4 py-3 text-[13px] text-[var(--er)]">Failed to load repositories</p>
            ) : !repos ? (
              <p className={muted}>Loading…</p>
            ) : repos.length === 0 ? (
              <EmptyState
                icon={BookMarked}
                title="No repositories yet"
                description="Create one, then push to it over HTTP."
                action={
                  <Link to="/new" className={btnPrimary}>
                    New repository
                  </Link>
                }
              />
            ) : shownRepos.length === 0 ? (
              <p className={muted}>No repositories match “{filter}”.</p>
            ) : (
              <ul className="py-1">
                {shownRepos.map((repo) => {
                  const Icon = repoIcon(repo);
                  return (
                    <li key={repo.id}>
                      <AppLink href={repoHref(repo.owner, repo.name)} className="flex items-start gap-2.5 px-4 py-2 transition-colors hover:bg-[var(--hd)]">
                        <Icon size={15} className="mt-0.5 shrink-0 text-[var(--mu)]" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px]">
                            <span className="text-[var(--mu)]">{repo.owner}/</span>
                            <span className="font-semibold text-[var(--tx)]">{repo.name}</span>
                          </span>
                          {repo.description && <span className="block truncate text-xs text-[var(--mu)]">{repo.description}</span>}
                        </span>
                      </AppLink>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel title="Organizations" icon={Building2} count={orgs?.length}>
            {orgsError ? (
              <p className="px-4 py-3 text-[13px] text-[var(--er)]">Failed to load organizations</p>
            ) : orgs && orgs.length > 0 ? (
              <ul className="py-1">
                {orgs.map((org) => (
                  <li key={org.id}>
                    <AppLink href={ownerPath(org.name)} className="flex items-center gap-2.5 px-4 py-2 transition-colors hover:bg-[var(--hd)]">
                      <Avatar username={org.name} size={28} square />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-[var(--tx)]">{org.name}</span>
                        {org.description && <span className="block truncate text-xs text-[var(--mu)]">{org.description}</span>}
                      </span>
                    </AppLink>
                  </li>
                ))}
              </ul>
            ) : orgs ? (
              <div className="px-4 py-3 text-[13px] text-[var(--mu)]">
                You're not in an organization.{" "}
                <Link to="/orgs/new" className="font-medium text-[var(--lk)] hover:underline">
                  Create one
                </Link>
              </div>
            ) : (
              <p className={muted}>Loading…</p>
            )}
          </Panel>
        </aside>
      </div>
    </>
  );
}

function Stat({ label, short, value, icon: Icon }: { label: string; short: string; value: number | undefined; icon: LucideIcon }) {
  return (
    <div className="rounded-lg border border-[var(--bd)] bg-[var(--pn)] px-3 py-3 sm:px-4">
      <div className="flex items-center gap-1.5 text-xs text-[var(--mu)]">
        <Icon size={13} aria-hidden />
        <span className="truncate sm:hidden">{short}</span>
        <span className="hidden truncate sm:inline">{label}</span>
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-[-0.02em] text-[var(--tx)]">{value ?? "–"}</div>
    </div>
  );
}
