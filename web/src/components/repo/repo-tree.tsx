import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, type ReactNode } from "react";
import { api, repoPath } from "@/lib/api";
import { blobHref, encodePath } from "@/lib/repo-paths";
import type { PathsResponse } from "@/lib/types";
import { FileTree } from "./file-tree";
import { repoKey } from "./use-repo";

/** Every file path at a ref, for the navigation tree. */
export function usePaths(owner: string, repo: string, ref: string) {
  return useQuery({
    queryKey: [...repoKey(owner, repo), "paths", ref],
    queryFn: () => api.get<PathsResponse>(repoPath(owner, repo, `/paths/${encodePath(ref)}`)),
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * The repo-wide file tree beside a file or directory page. Choosing a file
 * navigates to it; `⌘/Ctrl+P` opens the tree's fuzzy search.
 */
export function RepoTree({ owner, repo, gitRef, path }: { owner: string; repo: string; gitRef: string; path: string }) {
  const navigate = useNavigate();
  const { data } = usePaths(owner, repo, gitRef);
  // Fit the tree to its content (every file and directory open) up to the viewport, so small repos get no dead space.
  const rows = useMemo(() => {
    if (!data) return 0;
    const dirs = new Set(data.paths.flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
    return data.paths.length + dirs.size;
  }, [data]);
  if (!data) return null;
  return (
    <FileTree
      paths={data.paths}
      selectedPath={path || null}
      onSelect={(next) => void navigate({ to: blobHref(owner, repo, gitRef, next) as "/" })}
      className="overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]"
      style={{ height: `min(${Math.max(rows, 6) * 30 + 64}px, calc(100dvh - 140px))` }}
    />
  );
}

/** A page body with the file tree on the left on wide screens. */
export function WithRepoTree({ owner, repo, gitRef, path, children }: { owner: string; repo: string; gitRef: string; path: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-5">
      <div className="sticky top-4 hidden w-[264px] shrink-0 lg:block">
        <RepoTree owner={owner} repo={repo} gitRef={gitRef} path={path} />
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
