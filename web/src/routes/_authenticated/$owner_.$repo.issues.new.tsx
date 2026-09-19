import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnPrimary, input } from "@/components/controls";
import { MarkdownEditor } from "@/components/issues/editor";
import { AssigneesSection, LabelsSection } from "@/components/issues/sidebar";
import { issuesKey, useAssignable, useLabels } from "@/components/issues/use-issues";
import { Box } from "@/components/repo/bits";
import { RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage, toggle } from "@/lib/issues";
import type { Issue } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/issues/new")({
  component: NewIssuePage,
});

function NewIssuePage() {
  const { owner, repo: name } = Route.useParams();
  const { user } = Route.useRouteContext();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: repo } = useRepo(owner, name);
  const labels = useLabels(owner, name);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [assigned, setAssigned] = useState<string[]>([]);
  const candidates = useAssignable(repo!, user, []);
  const triage = canTriage(repo?.permission);
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  const create = useMutation({
    mutationFn: () => api.post<Issue>(repoPath(owner, name, "/issues"), { title: title.trim(), body, labels: picked, assignees: assigned }),
    onSuccess: async (issue) => {
      await qc.invalidateQueries({ queryKey: issuesKey(owner, name) });
      void navigate({ to: `${base}/issues/${issue.number}` as "/" });
    },
  });

  const submit = () => {
    if (title.trim() && !create.isPending) create.mutate();
  };

  return (
    <>
      <div className="border-b border-[var(--bd)] px-2.5 py-2 md:px-3.5">
        <h1 className="text-sm font-semibold md:text-[15px]">New issue</h1>
      </div>
      <RepoBody className="pt-3">
        <form
          className="grid gap-3.5 md:grid-cols-[minmax(0,1fr)_280px]"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="min-w-0 space-y-2">
            <input aria-label="Title" placeholder="Title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} className={input} maxLength={1000} />
            <MarkdownEditor label="Description" value={body} onChange={setBody} placeholder="Describe the issue (markdown)" onSubmit={submit} minRows={10} />
            {create.error && <p className="text-[var(--er)]">{create.error.message}</p>}
            <div className="flex justify-end gap-2">
              <AppLink href={`${base}/issues`} className={btn}>
                Cancel
              </AppLink>
              <button type="submit" className={btnPrimary} disabled={!title.trim() || create.isPending}>
                Submit new issue
              </button>
            </div>
          </div>
          {triage && (
            <aside className="min-w-0">
              <Box>
                <AssigneesSection
                  assignees={assigned.map((u, idx) => ({ id: idx, username: u }))}
                  candidates={candidates}
                  canEdit
                  onToggle={(u) => setAssigned((a) => toggle(a, u))}
                />
                <LabelsSection
                  labels={(labels.data ?? []).filter((l) => picked.includes(l.name))}
                  all={labels.data ?? []}
                  canEdit
                  onToggle={(n) => setPicked((p) => toggle(p, n))}
                  manageHref={`${base}/labels`}
                />
              </Box>
            </aside>
          )}
        </form>
      </RepoBody>
    </>
  );
}
