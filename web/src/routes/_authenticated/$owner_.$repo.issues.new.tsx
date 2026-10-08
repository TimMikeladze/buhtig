import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppLink } from "@/components/app-link";
import { btn, btnPrimary, input } from "@/components/controls";
import { MarkdownEditor } from "@/components/issues/editor";
import { AssigneesSection, LabelsSection } from "@/components/issues/sidebar";
import { issuesKey, useAssignable, useLabels } from "@/components/issues/use-issues";
import { Avatar } from "@/components/avatar";
import { container, RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage, toggle } from "@/lib/issues";
import type { Issue } from "@/lib/types";
import { cn } from "@/lib/utils";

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
      <div className={cn(container, "pt-6 pb-4")}>
        <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.015em] md:text-2xl">New issue</h1>
        <p className="mt-1 text-[13px] text-[var(--mu)]">
          in <span className="font-medium text-[var(--tx)]">{owner}/{name}</span>
        </p>
      </div>
      <div className="border-t border-[var(--bd)]">
      <RepoBody className="pt-6">
        <form
          className="grid gap-8 md:grid-cols-[minmax(0,1fr)_256px]"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="relative min-w-0 space-y-3 sm:pl-12">
            <span className="absolute top-0 left-0 hidden sm:block">
              <Avatar username={user.username} size={32} />
            </span>
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">Title</span>
              <input aria-label="Title" placeholder="A short, specific summary" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} className={cn(input, "h-9 text-[14px]")} maxLength={1000} />
            </label>
            <div>
              <span className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">Description</span>
              <MarkdownEditor label="Description" value={body} onChange={setBody} placeholder="What happened, what you expected, how to reproduce" onSubmit={submit} minRows={10} />
            </div>
            {create.error && <p className="text-[var(--er)]">{create.error.message}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <AppLink href={`${base}/issues`} className={btn}>
                Cancel
              </AppLink>
              <button type="submit" className={btnPrimary} disabled={!title.trim() || create.isPending}>
                Submit new issue
              </button>
            </div>
          </div>
          {triage && (
            <aside className="min-w-0 border-t border-[var(--bd)] pt-6 md:border-0 md:pt-0">
              <div>
                <AssigneesSection
                  assignees={assigned.map((u) => ({ id: u, username: u }))}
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
              </div>
            </aside>
          )}
        </form>
      </RepoBody>
      </div>
    </>
  );
}
