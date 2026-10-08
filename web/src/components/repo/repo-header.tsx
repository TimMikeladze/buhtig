import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { Archive, BookMarked, CircleDot, Code2, GitBranch, GitCommitHorizontal, GitFork, GitPullRequest, Lock, PlayCircle, Settings, SquareKanban, Star } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { AppLink, ownerPath, repoHref } from "@/components/app-link";
import { btn } from "@/components/controls";
import { api } from "@/lib/api";
import type { Repo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Pill } from "./bits";
import { container } from "./repo-bar";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
import { useOpenCounts } from "./use-repo";

type TabId = "code" | "issues" | "pulls" | "projects" | "actions" | "commits" | "branches" | "settings";

/** Which tab a `/:owner/:repo/...` path belongs to. */
export function tabOf(pathname: string): TabId {
  const first = pathname.split("/")[3] ?? "";
  if (first === "issues" || first === "labels" || first === "milestones") return "issues";
  if (first === "pulls" || first === "pull" || first === "compare") return "pulls";
  if (first === "projects") return "projects";
  if (first === "actions") return "actions";
  if (first === "commits" || first === "commit") return "commits";
  if (first === "branches" || first === "tags" || first === "releases") return "branches";
  if (first === "settings") return "settings";
  return "code";
}

function Count({ n }: { n: number | undefined }) {
  if (!n) return null;
  return <span className="ml-0.5 rounded-full bg-[var(--hv)] px-1.5 text-[11px] font-medium leading-[18px] text-[var(--mu)]">{n > 99 ? "99+" : n}</span>;
}

const TAB_ICONS: Record<TabId, LucideIcon> = {
  code: Code2,
  issues: CircleDot,
  pulls: GitPullRequest,
  projects: SquareKanban,
  actions: PlayCircle,
  commits: GitCommitHorizontal,
  branches: GitBranch,
  settings: Settings,
};

/** Repo context header: icon, `owner / name`, visibility, Star and Fork, description and topics, then the icon tabs. */
export function RepoHeader({ repo }: { repo: Repo }) {
  const { pathname } = useLocation();
  const base = repoHref(repo.owner, repo.name);
  const active = tabOf(pathname);
  const counts = useOpenCounts(repo.owner, repo.name);
  const star = useStar(repo);
  const fork = useFork(repo);
  const RepoIcon = repo.archived ? Archive : repo.visibility === "private" ? Lock : BookMarked;

  const tabs: { id: TabId; label: string; short?: string; href: string; count?: number }[] = [
    { id: "code", label: "Code", href: base },
    { id: "issues", label: "Issues", href: `${base}/issues`, count: counts.issues },
    { id: "pulls", label: "Pull requests", short: "PRs", href: `${base}/pulls`, count: counts.pulls },
    { id: "actions", label: "Actions", href: `${base}/actions` },
    { id: "projects", label: "Projects", href: `${base}/projects` },
    { id: "commits", label: "Commits", href: `${base}/commits/${encodeURIComponent(repo.default_branch)}` },
    { id: "branches", label: "Branches", href: `${base}/branches` },
  ];
  if (repo.raw_permission === "admin") tabs.push({ id: "settings", label: "Settings", href: `${base}/settings` });

  const compact = (
    <CompactBar
      actions={
        <button type="button" disabled={star.isPending} onClick={() => star.mutate(!repo.starred)} title={repo.starred ? "Unstar" : "Star"} aria-pressed={repo.starred} className={cn(btn, "h-7 px-2")}>
          <Star size={14} className={repo.starred ? "fill-[var(--ac)] text-[var(--ac)]" : "text-[var(--mu)]"} />
          <span className="mono text-xs text-[var(--mu)]">{repo.stargazers_count}</span>
        </button>
      }
    >
      <RepoIcon size={15} className="hidden shrink-0 text-[var(--mu)] sm:block" aria-hidden />
      <CompactTitle className="shrink-0 font-normal">
        <span className="hidden text-[var(--mu)] sm:inline">{repo.owner} / </span>
        <span className="font-semibold">{repo.name}</span>
      </CompactTitle>
      <nav aria-label="Repository (compact)" className="-my-2 ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto py-2 [scrollbar-width:none]">
        {tabs.map((t) => {
          const Icon = TAB_ICONS[t.id];
          const on = active === t.id;
          return (
            <AppLink
              key={t.id}
              href={t.href}
              aria-current={on ? "page" : undefined}
              title={t.label}
              className={cn(
                "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]",
                on && "bg-[var(--hv)] font-medium text-[var(--tx)]",
              )}
            >
              <Icon size={14} aria-hidden />
              <span className={cn("hidden xl:inline", on && "inline")}>{t.short ?? t.label}</span>
              {t.count ? <span className="text-[11px] text-[var(--mu)]">{t.count}</span> : null}
            </AppLink>
          );
        })}
      </nav>
    </CompactBar>
  );

  return (
    <CollapsibleHeader compact={compact}>
    <div className="border-b border-[var(--bd)] bg-[var(--pn)]">
      <div className={cn(container, "pt-4 md:pt-5")}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-0 items-center gap-2 text-lg md:text-xl">
            <RepoIcon size={18} className="shrink-0 text-[var(--mu)]" aria-hidden />
            <AppLink href={ownerPath(repo.owner)} className="shrink-0 text-[var(--lk)] hover:underline">
              {repo.owner}
            </AppLink>
            <span className="text-[var(--bd2)]">/</span>
            <AppLink href={base} className="min-w-0 truncate font-semibold tracking-[-0.01em] text-[var(--tx)]">
              {repo.name}
            </AppLink>
            <Pill className="ml-1 shrink-0 capitalize">{repo.visibility}</Pill>
            {repo.archived && <Pill className="shrink-0 border-[var(--wn)] text-[var(--wn)]">Archived</Pill>}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <StarButton repo={repo} star={star} />
            <button type="button" disabled={fork.isPending} onClick={() => fork.mutate()} title={`Fork ${repo.full_name} into your namespace`} className={cn(btn, "h-7 gap-0 overflow-hidden p-0")}>
              <span className="inline-flex items-center gap-1.5 px-2 sm:px-2.5">
                <GitFork size={14} className="text-[var(--mu)]" />
                <span className="hidden sm:inline">{fork.isPending ? "Forking…" : "Fork"}</span>
              </span>
              <span className="mono flex h-full items-center border-l border-[var(--bd2)] bg-[var(--hd)] px-2 text-xs text-[var(--mu)]">{repo.forks_count}</span>
            </button>
          </div>
        </div>
        {(repo.description || (repo.fork && repo.parent) || repo.topics.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-[var(--mu)]">
            {repo.fork && repo.parent && (
              <span className="inline-flex items-center gap-1">
                <GitFork size={13} /> forked from{" "}
                <AppLink href={`/${repo.parent}`} className="text-[var(--lk)] hover:underline">
                  {repo.parent}
                </AppLink>
              </span>
            )}
            {repo.description && <span className="min-w-0">{repo.description}</span>}
            {repo.topics.length > 0 && (
              <span className="flex flex-wrap gap-1">
                {repo.topics.map((t) => (
                  <AppLink key={t} href={`/search?q=${encodeURIComponent(t)}`} className="rounded-full bg-[var(--acb)] px-2 text-xs font-medium leading-[20px] text-[var(--ac)] hover:underline">
                    {t}
                  </AppLink>
                ))}
              </span>
            )}
          </div>
        )}
        {repo.archived && (
          <p className="mt-3 rounded-md border border-[color-mix(in_srgb,var(--wn)_40%,transparent)] bg-[color-mix(in_srgb,var(--wn)_10%,transparent)] px-3 py-2 text-[13px] text-[var(--tx)]">
            This repository is archived. It is read-only.
          </p>
        )}
        <nav aria-label="Repository" className="-mx-4 mt-3 flex gap-1 overflow-x-auto px-4 md:-mx-6 md:px-6 [scrollbar-width:none]">
          {tabs.map((t) => {
            const Icon = TAB_ICONS[t.id];
            return (
              <Tab key={t.id} href={t.href} on={active === t.id}>
                <Icon size={15} className="shrink-0 text-[var(--mu)]" aria-hidden />
                <span className="md:hidden">{t.short ?? t.label}</span>
                <span className="hidden md:inline">{t.label}</span>
                <Count n={t.count} />
              </Tab>
            );
          })}
        </nav>
      </div>
    </div>
    </CollapsibleHeader>
  );
}

function Tab({ href, on, children }: { href: string; on: boolean; children: React.ReactNode }) {
  return (
    <AppLink
      href={href}
      aria-current={on ? "page" : undefined}
      className={cn(
        "relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1 pt-1 pb-2.5 text-[13px] text-[var(--mu)] transition-colors",
        "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full",
        "hover:text-[var(--tx)]",
        on ? "font-semibold text-[var(--tx)] after:bg-[var(--ac)]" : "",
      )}
    >
      <span className="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-[var(--hv)]">{children}</span>
    </AppLink>
  );
}

/** Star / unstar; the count and `starred` flag live on the repo query. */
export function useStar(repo: Repo) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => {
      const path = `/user/starred/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
      return on ? api.put(path) : api.delete(path);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["repos", repo.owner, repo.name] }),
  });
}

/** Fork the repo into your namespace, then go there. */
export function useFork(repo: Repo) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Repo>(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/forks`),
    onSuccess: async (fork) => {
      await qc.invalidateQueries({ queryKey: ["repos"] });
      window.location.href = `/${encodeURIComponent(fork.owner)}/${encodeURIComponent(fork.name)}`;
    },
  });
}

export function StarButton({ repo, star }: { repo: Repo; star: ReturnType<typeof useStar> }) {
  return (
    <button
      type="button"
      disabled={star.isPending}
      onClick={() => star.mutate(!repo.starred)}
      title={repo.starred ? "Unstar this repository" : "Star this repository"}
      aria-pressed={repo.starred}
      className={cn(btn, "h-7 gap-0 overflow-hidden p-0")}
    >
      <span className="inline-flex items-center gap-1.5 px-2 sm:px-2.5">
        <Star size={14} className={repo.starred ? "fill-[var(--ac)] text-[var(--ac)]" : "text-[var(--mu)]"} />
        <span className="hidden sm:inline">{repo.starred ? "Starred" : "Star"}</span>
      </span>
      <span className="mono flex h-full items-center border-l border-[var(--bd2)] bg-[var(--hd)] px-2 text-xs text-[var(--mu)]">{repo.stargazers_count}</span>
    </button>
  );
}
