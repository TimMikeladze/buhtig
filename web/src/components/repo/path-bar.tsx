import { useMemo } from "react";
import { AppLink } from "@/components/app-link";
import { blobHref, breadcrumbs, resolveRefPath, splitPath, treeHref } from "@/lib/repo-paths";
import { CopyButton } from "./clone-box";
import { RefSwitcher } from "./ref-switcher";
import { RepoBar } from "./repo-bar";
import { useBranches, useRepo, useTags } from "./use-repo";

/** Splits a route splat into `{ref, path}` once branches and tags are known (refs may contain slashes); null while loading. */
export function useRefPath(owner: string, repo: string, splat: string | undefined) {
  const branches = useBranches(owner, repo);
  const tags = useTags(owner, repo);
  const loaded = !branches.isLoading && !tags.isLoading;
  return useMemo(() => {
    if (!loaded) return null;
    const names = [...(branches.data ?? []).map((b) => b.name), ...(tags.data ?? []).map((t) => t.name)];
    return resolveRefPath(splitPath(splat ?? ""), names);
  }, [loaded, branches.data, tags.data, splat]);
}

interface PathBarProps {
  owner: string;
  repo: string;
  gitRef: string;
  path: string;
  /** Both keep the path when the switcher changes ref. */
  kind: "tree" | "blob";
}

/** Switcher and breadcrumb (repo / dirs / file, with copy path) for a tree or blob page. */
export function PathBar({ owner, repo, gitRef, path, kind }: PathBarProps) {
  const { data } = useRepo(owner, repo);
  const crumbs = breadcrumbs(path);
  return (
    <RepoBar className="flex-nowrap">
      <RefSwitcher
        owner={owner}
        repo={repo}
        current={gitRef}
        defaultBranch={data?.default_branch ?? ""}
        hrefFor={(ref) => (kind === "blob" ? blobHref(owner, repo, ref, path) : treeHref(owner, repo, ref, path))}
      />
      <nav aria-label="Path" className="flex min-w-0 flex-wrap items-center gap-x-1 text-[15px] text-[var(--mu)]">
        <AppLink href={treeHref(owner, repo, gitRef)} className={crumbs.length ? "font-medium text-[var(--lk)] hover:underline" : "font-semibold text-[var(--tx)]"}>
          {repo}
        </AppLink>
        {crumbs.map((c, i) => (
          <span key={c.path} className="flex min-w-0 items-center gap-1">
            <span className="text-[var(--bd2)]">/</span>
            {i === crumbs.length - 1 ? (
              <b className="truncate font-semibold text-[var(--tx)]">{c.name}</b>
            ) : (
              <AppLink href={treeHref(owner, repo, gitRef, c.path)} className="text-[var(--lk)] hover:underline">
                {c.name}
              </AppLink>
            )}
          </span>
        ))}
        {path && <CopyButton text={path} what="Path copied" label="Copy path" className="size-6" />}
      </nav>
    </RepoBar>
  );
}
