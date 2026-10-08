import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { FileDiff, GitCommitHorizontal, MessageSquare } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { PullBadge, PullDot } from "@/components/pulls/pull-badge";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
import { PAGE_CAP, usePull, usePullCommits, usePullComments, usePullFiles, usePullReviews } from "@/components/pulls/use-pulls";
import { RelativeTime } from "@/components/relative-time";
import { container, RepoBody } from "@/components/repo/repo-bar";
import { ApiError } from "@/lib/api";
import { pullState } from "@/lib/pulls";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pull/$number")({
  component: PullLayout,
});

const chip = "mono rounded-md bg-[color-mix(in_srgb,var(--lk)_10%,transparent)] px-1.5 py-px text-xs text-[var(--lk)]";

function Count({ n }: { n: number | undefined }) {
  if (n === undefined) return null;
  return <span className="ml-0.5 rounded-full bg-[var(--hv)] px-1.5 text-[11px] font-medium leading-[18px] text-[var(--mu)]">{n >= PAGE_CAP ? `${PAGE_CAP}+` : n}</span>;
}

/** Title, state, branches and the Conversation / Commits / Files changed tabs shared by the three pull request screens. */
function PullLayout() {
  const { owner, repo, number: raw } = Route.useParams();
  const number = Number(raw);
  const valid = Number.isInteger(number) && number > 0;
  const { pathname } = useLocation();
  const pull = usePull(owner, repo, valid ? number : 0);
  const commits = usePullCommits(owner, repo, valid ? number : 0);
  const files = usePullFiles(owner, repo, valid ? number : 0);
  const comments = usePullComments(owner, repo, valid ? number : 0);
  const reviews = usePullReviews(owner, repo, valid ? number : 0);

  if (!valid) return <NotFound />;
  if (pull.error instanceof ApiError && pull.error.isNotFound) return <NotFound />;
  if (pull.error) return <p className={cn(container, "py-6 text-[var(--er)]")}>{pull.error.message}</p>;
  if (!pull.data) return <p className={cn(container, "py-6 text-[var(--mu)]")}>Loading…</p>;

  const pr = pull.data;
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${number}`;
  const tab = pathname.endsWith("/files") ? "files" : pathname.endsWith("/commits") ? "commits" : "conversation";
  const total = comments.data && reviews.data ? comments.data.length + reviews.data.length : undefined;
  const moreCommits = (commits.data?.length ?? 0) >= PAGE_CAP;
  const n = commits.data?.length ?? 0;

  const tabs = [
    { id: "conversation", label: "Conversation", short: "Conversation", icon: MessageSquare, href: base, count: total },
    { id: "commits", label: "Commits", short: "Commits", icon: GitCommitHorizontal, href: `${base}/commits`, count: commits.data?.length },
    { id: "files", label: "Files changed", short: "Files", icon: FileDiff, href: `${base}/files`, count: files.data?.length },
  ] as const;

  const compact = (
    <CompactBar>
      <PullDot state={pullState(pr)} draft={pr.draft} />
      <CompactTitle>
        {pr.title} <span className="font-normal text-[var(--mu)]">#{pr.number}</span>
      </CompactTitle>
      <span className="mono hidden shrink-0 text-xs text-[var(--mu)] lg:inline">
        {pr.base.ref} ← {pr.head.ref}
      </span>
      <nav aria-label="Pull request (compact)" className="ml-auto flex shrink-0 items-center gap-0.5">
        {tabs.map((t) => {
          const Icon = t.icon;
          const on = tab === t.id;
          return (
            <AppLink
              key={t.id}
              href={t.href}
              title={t.label}
              aria-current={on ? "page" : undefined}
              className={cn("flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)]", on && "bg-[var(--hv)] font-medium text-[var(--tx)]")}
            >
              <Icon size={14} aria-hidden />
              <span className="hidden md:inline">{t.short}</span>
              {t.count !== undefined && <span className="text-[11px] text-[var(--mu)]">{t.count}</span>}
            </AppLink>
          );
        })}
      </nav>
    </CompactBar>
  );

  return (
    <>
      <CollapsibleHeader compact={compact} className={cn(container, "pt-6")}>
        <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.015em] [overflow-wrap:anywhere] md:text-2xl">
          {pr.title} <span className="font-normal text-[var(--mu)]">#{pr.number}</span>
        </h1>
        <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13px] text-[var(--mu)]">
          <PullBadge state={pullState(pr)} draft={pr.draft} />
          <span className="min-w-0 leading-6">
            <b className="font-semibold text-[var(--tx)]">{pr.user.username}</b> {pr.merged ? "merged" : "wants to merge"}{" "}
            {n > 0 ? `${moreCommits ? `${n}+` : n} ${n === 1 && !moreCommits ? "commit" : "commits"} ` : ""}into <code className={chip}>{pr.base.ref}</code> from{" "}
            <code className={cn(chip, "[overflow-wrap:anywhere]")}>{pr.head.ref}</code>
            <span className="whitespace-nowrap">
              {" "}
              · opened <RelativeTime date={pr.created_at} />
            </span>
          </span>
        </div>
        <nav aria-label="Pull request" className="-mx-4 mt-4 flex gap-1 overflow-x-auto px-4 md:-mx-6 md:px-6 [scrollbar-width:none]">
          {tabs.map((t) => {
            const on = tab === t.id;
            const Icon = t.icon;
            return (
              <AppLink
                key={t.id}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "relative flex shrink-0 items-center whitespace-nowrap px-1 pt-1 pb-2.5 text-[13px] text-[var(--mu)] transition-colors hover:text-[var(--tx)]",
                  "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full",
                  on && "font-semibold text-[var(--tx)] after:bg-[var(--ac)]",
                )}
              >
                <span className="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-[var(--hv)]">
                  <Icon size={15} className="shrink-0 text-[var(--mu)]" aria-hidden />
                  <span className="md:hidden">{t.short}</span>
                  <span className="hidden md:inline">{t.label}</span>
                  <Count n={t.count} />
                </span>
              </AppLink>
            );
          })}
        </nav>
      </CollapsibleHeader>
      <div className="border-t border-[var(--bd)]">
        <RepoBody className="pt-6">
          <Outlet />
        </RepoBody>
      </div>
    </>
  );
}
