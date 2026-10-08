import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { btn, btnPrimary, btnSm, btnSmDanger, input } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { LabelChip } from "@/components/issues/label-chip";
import { issuesKey, useLabels } from "@/components/issues/use-issues";
import { AppLink } from "@/components/app-link";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RepoBar, RepoBody } from "@/components/repo/repo-bar";
import { repoKey, useRepo } from "@/components/repo/use-repo";
import { api, repoPath } from "@/lib/api";
import { canTriage, isHexColor, labelHex, presetColor } from "@/lib/issues";
import type { Label } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/labels")({
  component: LabelsPage,
});

interface Draft {
  name: string;
  color: string;
  description: string;
}

function LabelsPage() {
  const { owner, repo: name } = Route.useParams();
  const qc = useQueryClient();
  const { data: repo } = useRepo(owner, name);
  const labels = useLabels(owner, name);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const list = labels.data ?? [];
  const canEdit = canTriage(repo?.permission);
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  // A label change shows up on issues too.
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: [...repoKey(owner, name), "labels"] }), qc.invalidateQueries({ queryKey: issuesKey(owner, name) })]);
  const create = useMutation({
    mutationFn: (d: Draft) => api.post<Label>(repoPath(owner, name, "/labels"), { name: d.name.trim(), color: labelHex(d.color).slice(1), description: d.description }),
    onSuccess: async () => {
      await refresh();
      setCreating(false);
    },
  });
  const update = useMutation({
    mutationFn: ({ label, d }: { label: Label; d: Draft }) =>
      api.patch<Label>(repoPath(owner, name, `/labels/${encodeURIComponent(label.name)}`), { name: d.name.trim(), color: labelHex(d.color).slice(1), description: d.description }),
    onSuccess: async () => {
      await refresh();
      setEditing(null);
    },
  });
  const remove = useMutation({
    mutationFn: (label: Label) => api.delete(repoPath(owner, name, `/labels/${encodeURIComponent(label.name)}`)),
    onSuccess: async () => {
      await refresh();
      setConfirming(null);
    },
  });

  return (
    <>
      <RepoBar className="items-end">
        <div>
          <AppLink href={`${base}/issues`} className="inline-flex items-center gap-1 text-xs text-[var(--mu)] hover:text-[var(--lk)]">
            <ArrowLeft size={12} /> Issues
          </AppLink>
          <h1 className="mt-0.5 text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">Labels</h1>
        </div>
        <span className="ml-auto" />
        {canEdit && !creating && (
          <button type="button" className={btnPrimary} onClick={() => { create.reset(); setCreating(true); }}>
            <Plus /> New label
          </button>
        )}
      </RepoBar>
      <RepoBody>
        {creating && (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">New label</b>
            </BoxHeader>
            <LabelForm
              initial={{ name: "", color: presetColor(list.length), description: "" }}
              submitLabel="Create label"
              busy={create.isPending}
              error={create.error?.message}
              onSubmit={(d) => create.mutate(d)}
              onCancel={() => setCreating(false)}
            />
          </Box>
        )}
        <Box>
          <BoxHeader>
            <b className="font-semibold text-[var(--tx)]">
              {list.length} {list.length === 1 ? "label" : "labels"}
            </b>
          </BoxHeader>
          {labels.error ? (
            <p className="px-4 py-3 text-[var(--er)]">{labels.error.message}</p>
          ) : !labels.data ? (
            <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
          ) : list.length === 0 ? (
            <EmptyState icon={Tag} title="No labels yet" description="Labels group issues and pull requests by type, area or priority." />
          ) : (
            list.map((l) =>
              editing === l.id ? (
                <div key={l.id} className="border-b border-[var(--bd)] last:border-b-0">
                  <LabelForm
                    initial={{ name: l.name, color: l.color, description: l.description }}
                    submitLabel="Save"
                    busy={update.isPending}
                    error={update.error?.message}
                    onSubmit={(d) => update.mutate({ label: l, d })}
                    onCancel={() => setEditing(null)}
                  />
                </div>
              ) : (
                <div key={l.id} className="flex min-h-11 items-center gap-x-3 sm:gap-x-4 gap-y-1 border-b border-[var(--bd)] px-4 py-2 last:border-b-0 hover:bg-[var(--hd)]">
                  <span className="flex w-[130px] shrink-0 items-center sm:w-[200px]">
                    <LabelChip label={l} href={`${base}/issues?labels=${encodeURIComponent(l.name)}`} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[var(--mu)]">{l.description}</span>
                  <span className="mono hidden w-[64px] text-right text-[11px] text-[var(--mu)] sm:block">{labelHex(l.color)}</span>
                  {canEdit &&
                    (confirming === l.id ? (
                      <span className="ml-auto flex items-center gap-1.5">
                        <button type="button" className={btnSm} onClick={() => setConfirming(null)}>
                          Cancel
                        </button>
                        <button type="button" className={`${btnSmDanger} border-[var(--er)] text-[var(--er)]`} disabled={remove.isPending} onClick={() => remove.mutate(l)}>
                          Confirm delete
                        </button>
                      </span>
                    ) : (
                      <span className="ml-auto flex items-center gap-1.5">
                        <button type="button" className={btnSm} aria-label={`Edit ${l.name}`} onClick={() => { update.reset(); setEditing(l.id); }}>
                          <Pencil /> <span className="hidden sm:inline">Edit</span>
                        </button>
                        <button type="button" className={btnSmDanger} aria-label={`Delete ${l.name}`} onClick={() => { remove.reset(); setConfirming(l.id); }}>
                          <Trash2 /> <span className="hidden sm:inline">Delete</span>
                        </button>
                      </span>
                    ))}
                </div>
              ),
            )
          )}
          {remove.error && <p className="px-4 py-2 text-[var(--er)]">{remove.error.message}</p>}
        </Box>
      </RepoBody>
    </>
  );
}

interface LabelFormProps {
  initial: Draft;
  submitLabel: string;
  busy: boolean;
  error?: string;
  onSubmit: (d: Draft) => void;
  onCancel: () => void;
}

/** Name, color (native picker plus hex field) and description, with a live preview chip. */
function LabelForm({ initial, submitLabel, busy, error, onSubmit, onCancel }: LabelFormProps) {
  const [d, setD] = useState<Draft>({ ...initial, color: labelHex(initial.color) });
  const valid = d.name.trim() !== "" && isHexColor(d.color);
  return (
    <form
      className="flex flex-wrap items-end gap-3 bg-[var(--hd)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(d);
      }}
    >
      <div className="w-full sm:w-[180px]">
        <label className="mb-1 block text-xs font-medium text-[var(--tx)]" htmlFor="label-name">
          Name
        </label>
        <input id="label-name" autoFocus value={d.name} maxLength={100} onChange={(e) => setD({ ...d, name: e.target.value })} className={input} placeholder="bug" />
      </div>
      <div className="min-w-0 flex-1 basis-[200px]">
        <label className="mb-1 block text-xs font-medium text-[var(--tx)]" htmlFor="label-desc">
          Description
        </label>
        <input id="label-desc" value={d.description} maxLength={500} onChange={(e) => setD({ ...d, description: e.target.value })} className={input} placeholder="Optional" />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium text-[var(--tx)]" htmlFor="label-color">
          Color
        </label>
        <div className="flex items-center gap-1.5">
          <input
            type="color"
            aria-label="Pick color"
            value={isHexColor(d.color) ? labelHex(d.color).toLowerCase() : "#8d877a"}
            onChange={(e) => setD({ ...d, color: e.target.value })}
            className="h-7 w-8 cursor-pointer rounded-md border border-[var(--bd2)] bg-[var(--pn)] p-0.5"
          />
          <input id="label-color" value={d.color} maxLength={7} onChange={(e) => setD({ ...d, color: e.target.value })} className={`${input} mono w-[88px]`} aria-invalid={!isHexColor(d.color)} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <LabelChip label={{ name: d.name.trim() || "preview", color: d.color, description: "" }} />
        <button type="button" className={btn} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className={btnPrimary} disabled={!valid || busy}>
          {submitLabel}
        </button>
      </div>
      {error && <p className="w-full text-[var(--er)]">{error}</p>}
    </form>
  );
}
