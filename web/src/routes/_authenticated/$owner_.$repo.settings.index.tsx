import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Archive, Check, Trash2 } from "lucide-react";
import { btn, btnDanger, btnPrimary, input, textarea } from "@/components/controls";
import { repoKey, useBranches, useRepo } from "@/components/repo/use-repo";
import { ErrorLine, Field, SettingsSectionCard } from "@/components/settings/settings-layout";
import { selectClass } from "@/components/org/org-header";
import { api, repoPath } from "@/lib/api";
import type { Repo, Visibility } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/settings/")({
  component: GeneralPage,
});

const VISIBILITIES: Visibility[] = ["private", "internal", "public"];

function GeneralPage() {
  const { owner, repo: name } = Route.useParams();
  const { data: repo } = useRepo(owner, name);
  if (!repo) return null;
  return (
    <>
      <General repo={repo} />
      <Danger repo={repo} />
    </>
  );
}

function General({ repo }: { repo: Repo }) {
  const qc = useQueryClient();
  const branches = useBranches(repo.owner, repo.name);
  const [description, setDescription] = useState(repo.description);
  const [visibility, setVisibility] = useState<Visibility>(repo.visibility);
  const [defaultBranch, setDefaultBranch] = useState(repo.default_branch);
  const [topics, setTopics] = useState(repo.topics.join(", "));
  const names = (branches.data ?? []).map((b) => b.name);
  if (!names.includes(defaultBranch)) names.push(defaultBranch);
  const topicList = topics.split(",").map((t) => t.trim()).filter(Boolean);
  const dirty =
    description !== repo.description ||
    visibility !== repo.visibility ||
    defaultBranch !== repo.default_branch ||
    topicList.join(",") !== repo.topics.join(",");

  const save = useMutation({
    mutationFn: () =>
      api.patch<Repo>(repoPath(repo.owner, repo.name), {
        description,
        visibility,
        default_branch: defaultBranch,
        topics: topicList,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(repoKey(repo.owner, repo.name), updated);
      return qc.invalidateQueries({ queryKey: repoKey(repo.owner, repo.name) });
    },
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api.patch<Repo>(repoPath(repo.owner, repo.name), { archived }),
    onSuccess: (updated) => qc.setQueryData(repoKey(repo.owner, repo.name), updated),
  });

  return (
    <>
      <SettingsSectionCard title="General" description="How the repository is described and who can see it.">
        <form
          className="flex flex-col gap-5 px-5 py-5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field id="repo-name" label="Repository name" hint="Names can't be changed.">
            <input id="repo-name" className={`${input} mono max-w-md bg-[var(--hd)]! text-[var(--mu)]`} value={repo.full_name} readOnly />
          </Field>
          <Field id="repo-desc" label="Description">
            <textarea id="repo-desc" className={textarea} rows={2} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-5">
            <Field id="repo-vis" label="Visibility">
              <select id="repo-vis" className={`${selectClass} w-[160px] capitalize`} value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
                {VISIBILITIES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="repo-branch" label="Default branch">
              <select id="repo-branch" className={`${selectClass} mono w-[220px] max-w-full`} value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)}>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field id="repo-topics" label="Topics" hint="Comma-separated: cli, go, homelab">
            <input id="repo-topics" className={input} maxLength={600} value={topics} onChange={(e) => setTopics(e.target.value)} />
          </Field>
          <ErrorLine error={save.error} className="px-0 py-0" />
          <div className="-mx-5 -mb-5 flex items-center gap-3 border-t border-[var(--bd)] bg-[var(--hd)] px-5 py-3">
            <button type="submit" className={btnPrimary} disabled={!dirty || save.isPending}>
              {save.isPending ? "Saving…" : "Save changes"}
            </button>
            {save.isSuccess && !dirty && (
              <span className="inline-flex items-center gap-1 text-xs text-[var(--ok)]">
                <Check size={13} /> Saved
              </span>
            )}
            {dirty && <span className="text-xs text-[var(--mu)]">Unsaved changes</span>}
          </div>
        </form>
      </SettingsSectionCard>
      <SettingsSectionCard
        title={repo.archived ? "Archived" : "Archive"}
        description={repo.archived ? "This repository is archived: read-only for everyone, including pushes." : "Archiving makes the repository read-only for everyone. You can undo it."}
        actions={
          <button type="button" className={btn} disabled={archive.isPending} onClick={() => archive.mutate(!repo.archived)}>
            <Archive /> {repo.archived ? "Un-archive" : "Archive"}
          </button>
        }
      >
        {archive.error && <ErrorLine error={archive.error} className="px-5" />}
      </SettingsSectionCard>
    </>
  );
}

/** Deleting takes typing the full name: it removes the repo, its issues and PRs. */
function Danger({ repo }: { repo: Repo }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api.delete(repoPath(repo.owner, repo.name)),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: repoKey(repo.owner, repo.name) });
      await qc.invalidateQueries({ queryKey: ["repos"] });
      void navigate({ to: "/" });
    },
  });
  return (
    <SettingsSectionCard danger title="Danger zone" description="Deleting removes the git data, issues, pull requests and webhooks for good. There is no undo.">
      <div className="flex flex-col gap-3 px-5 py-4">
        {open ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed === repo.full_name) remove.mutate();
            }}
          >
            <Field id="repo-confirm" label={`Type ${repo.full_name} to confirm`} className="min-w-0 flex-1 basis-[240px]">
              <input id="repo-confirm" className={`${input} mono`} autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </Field>
            <button type="button" className={btn} onClick={() => { setOpen(false); setTyped(""); }}>
              Cancel
            </button>
            <button type="submit" className={btnDanger} disabled={typed !== repo.full_name || remove.isPending}>
              <Trash2 /> Delete repository
            </button>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-[var(--tx)]">Delete this repository</p>
              <p className="text-xs text-[var(--mu)]">You'll be asked to type its full name.</p>
            </div>
            <button type="button" className={btnDanger} onClick={() => { remove.reset(); setOpen(true); }}>
              <Trash2 /> Delete repository…
            </button>
          </div>
        )}
        <ErrorLine error={remove.error} className="px-0 py-0" />
      </div>
    </SettingsSectionCard>
  );
}
