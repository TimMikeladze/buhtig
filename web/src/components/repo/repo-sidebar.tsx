import type { ReactNode } from "react";
import { AppLink, ownerPath } from "@/components/app-link";
import { treeHref } from "@/lib/repo-paths";
import type { Repo } from "@/lib/types";
import { Box, Dot, Sha } from "./bits";
import { CloneBox } from "./clone-box";
import { useBranches, useTags } from "./use-repo";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0">
      <h4 className="mb-[3px] text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">{title}</h4>
      {children}
    </div>
  );
}

/** Facts about the repo: about, clone, repo details, branches, tags. */
export function RepoSidebar({ repo }: { repo: Repo }) {
  const branches = useBranches(repo.owner, repo.name);
  const tags = useTags(repo.owner, repo.name);
  const shownBranches = (branches.data ?? []).slice(0, 5);
  const shownTags = (tags.data ?? []).slice(0, 5);
  const base = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  return (
    <Box>
      <Section title="About">{repo.description || <span className="text-[var(--mu)]">No description.</span>}</Section>
      <Section title="Clone">
        <CloneBox owner={repo.owner} repo={repo.name} className="my-0.5" />
        <span className="text-[var(--mu)]">Use a token as the password for private repos.</span>
      </Section>
      <Section title="Repo">
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-px">
          <span className="text-[var(--mu)]">default</span>
          <span>{repo.default_branch}</span>
          <span className="text-[var(--mu)]">owner</span>
          <AppLink href={ownerPath(repo.owner)} className="text-[var(--lk)]">
            {repo.owner}
          </AppLink>
          <span className="text-[var(--mu)]">visibility</span>
          <span>{repo.visibility}</span>
          <span className="text-[var(--mu)]">created</span>
          <span>{repo.created_at.slice(0, 10)}</span>
        </div>
      </Section>
      {shownBranches.length > 0 && (
        <Section title="Branches">
          {shownBranches.map((b) => (
            <div key={b.name} className="flex items-center gap-[5px] py-px">
              <Dot tone={b.default ? "ok" : "warn"} />
              <AppLink href={treeHref(repo.owner, repo.name, b.name)} className="min-w-0 truncate text-[var(--tx)] hover:underline">
                {b.name}
              </AppLink>
              {b.default && <span className="text-[var(--mu)]">· default</span>}
            </div>
          ))}
          {(branches.data?.length ?? 0) > shownBranches.length && (
            <AppLink href={`${base}/branches`} className="text-[var(--mu)] hover:text-[var(--tx)]">
              + {branches.data!.length - shownBranches.length} more
            </AppLink>
          )}
        </Section>
      )}
      {shownTags.length > 0 && (
        <Section title="Tags">
          {shownTags.map((t) => (
            <div key={t.name} className="flex items-center gap-2 py-px">
              <AppLink href={treeHref(repo.owner, repo.name, t.name)} className="text-[var(--ac)] hover:underline">
                {t.name}
              </AppLink>
              <span className="text-[var(--mu)]">
                <Sha owner={repo.owner} repo={repo.name} sha={t.commit.sha} className="text-[var(--mu)]" />
              </span>
            </div>
          ))}
          {(tags.data?.length ?? 0) > shownTags.length && (
            <AppLink href={`${base}/tags`} className="text-[var(--mu)] hover:text-[var(--tx)]">
              + {tags.data!.length - shownTags.length} more
            </AppLink>
          )}
        </Section>
      )}
    </Box>
  );
}
