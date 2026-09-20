import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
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
  if (!data) return null;
  return (
    <FileTree
      paths={data.paths}
      selectedPath={path || null}
      onSelect={(next) => void navigate({ to: blobHref(owner, repo, gitRef, next) as "/" })}
      className="rounded-[var(--radius)] border border-[var(--bd)] bg-[var(--pn)]"
      style={{ height: "calc(100vh - 150px)" }}
    />
  );
}

/** A page body with the file tree on the left on wide screens. */
export function WithRepoTree({ owner, repo, gitRef, path, children }: { owner: string; repo: string; gitRef: string; path: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <div className="hidden w-[260px] shrink-0 lg:block">
        <RepoTree owner={owner} repo={repo} gitRef={gitRef} path={path} />
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
