import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { AppLink } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { PullBadge } from "@/components/pulls/pull-badge";
import { PAGE_CAP, usePull, usePullCommits, usePullComments, usePullFiles, usePullReviews } from "@/components/pulls/use-pulls";
import { RelativeTime } from "@/components/relative-time";
import { RepoBody } from "@/components/repo/repo-bar";
import { ApiError } from "@/lib/api";
import { pullState } from "@/lib/pulls";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/pull/$number")({
  component: PullLayout,
});

const chip = "rounded-[2px] bg-[var(--hd)] px-1 text-[var(--tx)]";

function Count({ n }: { n: number | undefined }) {
  if (n === undefined) return null;
  return <em className="ml-1 rounded-[8px] border border-[var(--bd)] bg-[var(--hd)] px-[5px] text-[10px] not-italic">{n >= PAGE_CAP ? `${PAGE_CAP}+` : n}</em>;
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
  if (pull.error) return <p className="p-3.5 text-[var(--er)]">{pull.error.message}</p>;
  if (!pull.data) return <p className="p-3.5 text-[var(--mu)]">Loading…</p>;

  const pr = pull.data;
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${number}`;
  const tab = pathname.endsWith("/files") ? "files" : pathname.endsWith("/commits") ? "commits" : "conversation";
  const total = comments.data && reviews.data ? comments.data.length + reviews.data.length : undefined;
  const moreCommits = (commits.data?.length ?? 0) >= PAGE_CAP;
  const adds = files.data?.reduce((n, f) => n + f.additions, 0);
  const dels = files.data?.reduce((n, f) => n + f.deletions, 0);
  const n = commits.data?.length ?? 0;

  const tabs = [
    { id: "conversation", label: "Conversation", short: "Conv", href: base, count: total },
    { id: "commits", label: "Commits", short: "Commits", href: `${base}/commits`, count: commits.data?.length },
    { id: "files", label: "Files changed", short: "Files", href: `${base}/files`, count: files.data?.length },
  ] as const;

  return (
    <>
      <div className="border-b border-[var(--bd)] px-2.5 pt-2 md:px-3.5">
        <h1 className="text-sm font-semibold [overflow-wrap:anywhere] md:text-[15px]">
          {pr.title} <span className="font-normal text-[var(--mu)]">#{pr.number}</span>
        </h1>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--mu)]">
          <PullBadge state={pullState(pr)} />
          <span className="min-w-0">
            <b className="font-semibold text-[var(--tx)]">{pr.user.username}</b> wants to merge {n > 0 ? `${moreCommits ? `${n}+` : n} ${n === 1 && !moreCommits ? "commit" : "commits"} ` : ""}into <code className={chip}>{pr.base.ref}</code> from{" "}
            <code className={cn(chip, "[overflow-wrap:anywhere]")}>{pr.head.ref}</code>
          </span>
          <span>
            · opened <RelativeTime date={pr.created_at} />
          </span>
        </div>
        <nav aria-label="Pull request" className="-mx-2.5 mt-2 flex gap-0.5 overflow-x-auto px-2.5 md:-mx-3.5 md:px-3.5">
          {tabs.map((t) => (
            <AppLink
              key={t.id}
              href={t.href}
              aria-current={tab === t.id ? "page" : undefined}
              className={cn("whitespace-nowrap border-b-2 border-transparent px-2.5 py-[5px] text-[var(--mu)] hover:text-[var(--tx)]", tab === t.id && "border-[var(--ac)] font-semibold text-[var(--tx)]")}
            >
              <span className="md:hidden">{t.short}</span>
              <span className="hidden md:inline">{t.label}</span>
              <Count n={t.count} />
              {t.id === "files" && adds !== undefined && files.data!.length < PAGE_CAP && (
                <span className="ml-1.5 hidden md:inline">
                  <span className="text-[var(--ok)]">+{adds}</span> <span className="text-[var(--er)]">−{dels}</span>
                </span>
              )}
            </AppLink>
          ))}
        </nav>
      </div>
      <RepoBody className="pt-3">
        <Outlet />
      </RepoBody>
    </>
  );
}
