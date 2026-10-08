import { Archive, BookMarked, GitFork, Lock, Star } from "lucide-react";
import { AppLink, repoHref } from "@/components/app-link";
import { Pill } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import type { Repo } from "@/lib/types";
import { cn } from "@/lib/utils";

export const repoIcon = (r: Pick<Repo, "archived" | "visibility">) => (r.archived ? Archive : r.visibility === "private" ? Lock : BookMarked);

/** A repository as a card: icon, name, visibility, description, then stars, forks and age. */
export function RepoCard({ repo, showOwner = false, className }: { repo: Repo; showOwner?: boolean; className?: string }) {
  const Icon = repoIcon(repo);
  return (
    <AppLink
      href={repoHref(repo.owner, repo.name)}
      className={cn(
        "group flex min-h-[124px] flex-col rounded-lg border border-[var(--bd)] bg-[var(--pn)] p-4 transition-[border-color,box-shadow] hover:border-[var(--bd2)] hover:shadow-[0_2px_10px_rgb(0_0_0/0.05)]",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon size={15} className="shrink-0 text-[var(--mu)]" aria-hidden />
        <span className="min-w-0 truncate text-[14px] font-semibold text-[var(--lk)] group-hover:underline">
          {showOwner && <span className="font-normal">{repo.owner} / </span>}
          {repo.name}
        </span>
        <Pill className="ml-auto shrink-0 capitalize">{repo.visibility}</Pill>
      </div>
      <p className={cn("mt-2 line-clamp-2 text-[13px]", repo.description ? "text-[var(--mu)]" : "italic text-[var(--mu)] opacity-70")}>{repo.description || "No description"}</p>
      <div className="mt-auto flex items-center gap-4 pt-3 text-xs text-[var(--mu)]">
        <span className="inline-flex items-center gap-1" title="Stars">
          <Star size={13} /> {repo.stargazers_count}
        </span>
        <span className="inline-flex items-center gap-1" title="Forks">
          <GitFork size={13} /> {repo.forks_count}
        </span>
        {repo.fork && repo.parent && <span className="min-w-0 truncate">forked from {repo.parent}</span>}
        <span className="ml-auto shrink-0">
          Created <RelativeTime date={repo.created_at} />
        </span>
      </div>
    </AppLink>
  );
}
