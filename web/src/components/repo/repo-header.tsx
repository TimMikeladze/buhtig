import { useLocation } from "@tanstack/react-router";
import { AppLink, ownerPath, repoHref } from "@/components/app-link";
import type { Repo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Pill } from "./bits";
import { useBranches, useOpenCounts, useTags } from "./use-repo";

type TabId = "code" | "issues" | "pulls" | "actions" | "commits" | "branches" | "settings";

/** Which tab a `/:owner/:repo/...` path belongs to. */
export function tabOf(pathname: string): TabId {
  const first = pathname.split("/")[3] ?? "";
  if (first === "issues" || first === "labels") return "issues";
  if (first === "pulls" || first === "pull" || first === "compare") return "pulls";
  if (first === "actions") return "actions";
  if (first === "commits" || first === "commit") return "commits";
  if (first === "branches" || first === "tags") return "branches";
  if (first === "settings") return "settings";
  return "code";
}

function Count({ n }: { n: number | undefined }) {
  if (!n) return null;
  return <em className="ml-1 rounded-[8px] border border-[var(--bd)] bg-[var(--hd)] px-[5px] text-[10px] not-italic">{n > 99 ? "99+" : n}</em>;
}

/** Repo context header: `owner / name`, visibility pill, description, facts, and the tabs. */
export function RepoHeader({ repo }: { repo: Repo }) {
  const { pathname } = useLocation();
  const base = repoHref(repo.owner, repo.name);
  const active = tabOf(pathname);
  const branches = useBranches(repo.owner, repo.name);
  const tags = useTags(repo.owner, repo.name);
  const counts = useOpenCounts(repo.owner, repo.name);

  const tabs: { id: TabId; label: string; short?: string; href: string; count?: number }[] = [
    { id: "code", label: "Code", href: base },
    { id: "issues", label: "Issues", href: `${base}/issues`, count: counts.issues },
    { id: "pulls", label: "Pull requests", short: "PRs", href: `${base}/pulls`, count: counts.pulls },
    { id: "actions", label: "Actions", href: `${base}/actions` },
    { id: "commits", label: "Commits", href: `${base}/commits/${encodeURIComponent(repo.default_branch)}` },
    { id: "branches", label: "Branches", href: `${base}/branches` },
  ];

  return (
    <div className="border-b border-[var(--bd)] bg-[var(--pn)] px-2.5 pt-2 md:px-3.5 md:pt-2.5">
      <div className="flex items-center gap-2 text-sm md:text-[15px]">
        <AppLink href={ownerPath(repo.owner)} className="shrink-0 text-[var(--lk)]">
          {repo.owner}
        </AppLink>
        <span className="text-[var(--mu)]">/</span>
        <AppLink href={base} className="min-w-0 truncate font-semibold text-[var(--tx)]">
          {repo.name}
        </AppLink>
        <Pill className="shrink-0">{repo.visibility}</Pill>
        {repo.description && <span className="hidden min-w-0 truncate text-[11px] text-[var(--mu)] md:inline">{repo.description}</span>}
        <span className="ml-auto hidden shrink-0 gap-3.5 text-[11px] text-[var(--mu)] md:flex">
          {branches.data && (
            <AppLink href={`${base}/branches`} className="hover:text-[var(--tx)]">
              {branches.data.length} {branches.data.length === 1 ? "branch" : "branches"}
            </AppLink>
          )}
          {tags.data && (
            <AppLink href={`${base}/tags`} className="hover:text-[var(--tx)]">
              {tags.data.length} {tags.data.length === 1 ? "tag" : "tags"}
            </AppLink>
          )}
        </span>
      </div>
      <nav aria-label="Repository" className="-mx-2.5 mt-2 flex gap-0.5 overflow-x-auto px-2.5 md:-mx-3.5 md:px-3.5">
        {tabs.map((t) => (
          <Tab key={t.id} href={t.href} on={active === t.id}>
            <span className="md:hidden">{t.short ?? t.label}</span>
            <span className="hidden md:inline">{t.label}</span>
            <Count n={t.count} />
          </Tab>
        ))}
        <span className="flex-1" />
        {repo.permission === "admin" && (
          <Tab href={`${base}/settings`} on={active === "settings"}>
            Settings
          </Tab>
        )}
      </nav>
    </div>
  );
}

function Tab({ href, on, children }: { href: string; on: boolean; children: React.ReactNode }) {
  return (
    <AppLink
      href={href}
      aria-current={on ? "page" : undefined}
      className={cn(
        "whitespace-nowrap border-b-2 border-transparent px-2.5 py-[5px] text-[var(--mu)] hover:text-[var(--tx)]",
        on && "border-[var(--ac)] font-semibold text-[var(--tx)]",
      )}
    >
      {children}
    </AppLink>
  );
}
