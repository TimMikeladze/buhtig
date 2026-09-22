import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btnPrimary, input } from "@/components/controls";
import { Denied, OrgScreen } from "@/components/org/org-screen";
import { FieldLabel, orgHref } from "@/components/org/org-header";
import { useOrgProjects, useProjectWrites } from "@/components/projects/use-projects";
import { ProjectList } from "@/components/projects/project-list";
import { Box, BoxHeader } from "@/components/repo/bits";
import { ApiError, api } from "@/lib/api";

export const Route = createFileRoute("/_authenticated/orgs/$org/projects")({
  component: OrgProjectsPage,
});

function OrgProjectsPage() {
  const { org } = Route.useParams();
  const { user } = Route.useRouteContext();
  return (
    <OrgScreen org={org} me={user.username} active="projects">
      {() => <Projects org={org} />}
    </OrgScreen>
  );
}

function Projects({ org }: { org: string }) {
  const list = useOrgProjects(org);
  const writes = useProjectWrites(0);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  if (list.error instanceof ApiError && list.error.status === 403) return <Denied>Only members of {org} can see its projects.</Denied>;
  if (list.error) return <p className="text-[var(--er)]">{list.error.message}</p>;
  if (!list.data) return <p className="text-[var(--mu)]">Loading…</p>;

  return (
    <>
      <Box>
        <BoxHeader>
          <b className="font-semibold text-[var(--tx)]">
            {list.data.length} {list.data.length === 1 ? "project" : "projects"}
          </b>
        </BoxHeader>
        <ProjectList projects={list.data} />
      </Box>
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
              .mutateAsync(() => api.post(`/orgs/${encodeURIComponent(org)}/projects`, { title: title.trim(), short_description: description.trim() || undefined }))
              .then(() => {
                setTitle("");
                setDescription("");
              })
              .catch(() => undefined);
          }}
        >
          <div className="w-full sm:w-[220px]">
            <FieldLabel htmlFor="project-title">Title</FieldLabel>
            <input id="project-title" className={input} value={title} maxLength={128} onChange={(e) => setTitle(e.target.value)} placeholder="Roadmap" />
          </div>
          <div className="min-w-0 flex-1 basis-[200px]">
            <FieldLabel htmlFor="project-desc">Short description</FieldLabel>
            <input id="project-desc" className={input} value={description} maxLength={512} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
          </div>
          <button type="submit" className={btnPrimary} disabled={writes.isPending || !title.trim()}>
            Create project
          </button>
          {writes.error && <p className="w-full text-[var(--er)]">{writes.error.message}</p>}
        </form>
      </Box>
      <p className="pt-3 text-[11px] text-[var(--mu)]">
        See also <AppLink href={orgHref(org)} className="text-[var(--lk)]">repositories</AppLink>.
      </p>
    </>
  );
}
