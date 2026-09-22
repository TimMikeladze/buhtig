import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btnPrimary, input } from "@/components/controls";
import { useProjectWrites, useRepoProjects } from "@/components/projects/use-projects";
import { ProjectList } from "@/components/projects/project-list";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { api } from "@/lib/api";
import { canTriage } from "@/lib/issues";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/projects/")({
  component: RepoProjectsPage,
});

function RepoProjectsPage() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  const list = useRepoProjects(owner, name);
  const writes = useProjectWrites(0);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const canCreate = canTriage(repo?.permission);

  return (
    <>
      <RepoBar>
        <span className="ml-auto" />
        <AppLink href={`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`} className="inline-flex h-[22px] items-center px-1 text-[var(--mu)] hover:text-[var(--tx)]">
          Issues
        </AppLink>
      </RepoBar>
      <RepoBody>
        <Box>
          <BoxHeader>
            <b className="font-semibold text-[var(--tx)]">
              {list.data?.length ?? "…"} {list.data?.length === 1 ? "project" : "projects"}
            </b>
          </BoxHeader>
          {list.error ? (
            <p className="px-2.5 py-2 text-[var(--er)]">{list.error.message}</p>
          ) : !list.data ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : (
            <ProjectList projects={list.data} />
          )}
        </Box>
        {canCreate && (
          <Box className="mt-3.5">
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">New project</b>
            </BoxHeader>
            <form
              className="flex flex-wrap items-end gap-2 p-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!title.trim()) return;
                void writes
                  .mutateAsync(() =>
                    api.post(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/projects`, {
                      title: title.trim(),
                      short_description: description.trim() || undefined,
                    }),
                  )
                  .then(() => {
                    setTitle("");
                    setDescription("");
                  })
                  .catch(() => undefined);
              }}
            >
              <div className="w-full sm:w-[220px]">
                <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Title</span>
                <input aria-label="Project title" className={input} value={title} maxLength={128} onChange={(e) => setTitle(e.target.value)} placeholder="Board" />
              </div>
              <div className="min-w-0 flex-1 basis-[200px]">
                <span className="mb-0.5 block text-[11px] text-[var(--mu)]">Short description</span>
                <input aria-label="Short description" className={input} value={description} maxLength={512} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
              </div>
              <button type="submit" className={btnPrimary} disabled={writes.isPending || !title.trim()}>
                Create project
              </button>
              {writes.error && <p className="w-full text-[var(--er)]">{writes.error.message}</p>}
            </form>
          </Box>
        )}
      </RepoBody>
    </>
  );
}
