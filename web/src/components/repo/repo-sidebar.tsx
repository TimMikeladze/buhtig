import { CalendarDays, Eye, GitBranch, GitFork, Lock, Star, Tag, User } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { AppLink, ownerPath } from "@/components/app-link";
import { treeHref } from "@/lib/repo-paths";
import type { Repo } from "@/lib/types";
import { Sha } from "./bits";
import { CloneBox } from "./clone-box";
import { useBranches, useTags } from "./use-repo";

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-[var(--bd)] py-4 first:pt-0 last:border-b-0">
      <h2 className="mb-2.5 flex items-center text-[14px] font-semibold text-[var(--tx)]">
        {title}
        {action && <span className="ml-auto text-xs font-normal">{action}</span>}
      </h2>
      {children}
    </section>
  );
}

function Fact({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <li className="flex min-w-0 items-center gap-2.5 text-[13px] text-[var(--mu)]">
      <Icon size={15} className="shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </li>
  );
}

const moreLink = "text-[var(--mu)] hover:text-[var(--lk)]";

/** Facts about the repo: about and key facts, clone, branches, tags. */
export function RepoSidebar({ repo }: { repo: Repo }) {
  const branches = useBranches(repo.owner, repo.name);
  const tags = useTags(repo.owner, repo.name);
  const shownBranches = (branches.data ?? []).slice(0, 5);
  const shownTags = (tags.data ?? []).slice(0, 5);
  const base = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  const created = new Date(repo.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  return (
    <div>
      <Section title="About">
        <p className={repo.description ? "mb-3 text-[14px] leading-relaxed text-[var(--tx)]" : "mb-3 text-[var(--mu)] italic"}>{repo.description || "No description provided."}</p>
        <ul className="space-y-2">
          <Fact icon={GitBranch}>
            default <span className="mono text-xs text-[var(--tx)]">{repo.default_branch}</span>
          </Fact>
          <Fact icon={repo.visibility === "private" ? Lock : Eye}>
            <span className="capitalize">{repo.visibility}</span> repository
          </Fact>
          <Fact icon={User}>
            owned by{" "}
            <AppLink href={ownerPath(repo.owner)} className="font-medium text-[var(--lk)] hover:underline">
              {repo.owner}
            </AppLink>
          </Fact>
          <Fact icon={Star}>
            <b className="font-semibold text-[var(--tx)]">{repo.stargazers_count}</b> {repo.stargazers_count === 1 ? "star" : "stars"}
          </Fact>
          <Fact icon={GitFork}>
            <b className="font-semibold text-[var(--tx)]">{repo.forks_count}</b> {repo.forks_count === 1 ? "fork" : "forks"}
          </Fact>
          <Fact icon={CalendarDays}>created {created}</Fact>
        </ul>
      </Section>
      <Section title="Clone">
        <CloneBox owner={repo.owner} repo={repo.name} />
        <p className="mt-2 text-xs text-[var(--mu)]">Use a token as the password for private repos.</p>
      </Section>
      {shownBranches.length > 0 && (
        <Section
          title="Branches"
          action={
            <AppLink href={`${base}/branches`} className={moreLink}>
              {branches.data!.length > shownBranches.length ? `View all ${branches.data!.length}` : "Manage"}
            </AppLink>
          }
        >
          <ul className="space-y-1.5">
            {shownBranches.map((b) => (
              <li key={b.name} className="flex min-w-0 items-center gap-2">
                <GitBranch size={14} className="shrink-0 text-[var(--mu)]" />
                <AppLink href={treeHref(repo.owner, repo.name, b.name)} className="mono min-w-0 truncate text-[12.5px] text-[var(--tx)] hover:text-[var(--lk)] hover:underline">
                  {b.name}
                </AppLink>
                {b.default && <span className="shrink-0 rounded-full border border-[var(--bd2)] px-1.5 text-[11px] leading-[16px] text-[var(--mu)]">default</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {shownTags.length > 0 && (
        <Section
          title="Tags"
          action={
            tags.data!.length > shownTags.length ? (
              <AppLink href={`${base}/tags`} className={moreLink}>
                View all {tags.data!.length}
              </AppLink>
            ) : undefined
          }
        >
          <ul className="space-y-1.5">
            {shownTags.map((t) => (
              <li key={t.name} className="flex min-w-0 items-center gap-2">
                <Tag size={14} className="shrink-0 text-[var(--mu)]" />
                <AppLink href={treeHref(repo.owner, repo.name, t.name)} className="mono min-w-0 truncate text-[12.5px] font-medium text-[var(--tx)] hover:text-[var(--lk)] hover:underline">
                  {t.name}
                </AppLink>
                <Sha owner={repo.owner} repo={repo.name} sha={t.commit.sha} className="ml-auto shrink-0 text-[var(--mu)]" />
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
