import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { btn, btnPrimary, input } from "@/components/controls";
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
      <RepoBar>
        <AppLink href={`${base}/issues`} className="text-[var(--mu)] hover:text-[var(--tx)]">
          ← Issues
        </AppLink>
        <span className="ml-auto" />
        {canEdit && !creating && (
          <button type="button" className={btnPrimary} onClick={() => { create.reset(); setCreating(true); }}>
            New label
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
            <p className="px-2.5 py-2 text-[var(--er)]">{labels.error.message}</p>
          ) : !labels.data ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : list.length === 0 ? (
            <p className="px-2.5 py-3 text-[var(--mu)]">No labels yet.</p>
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
                <div key={l.id} className="flex min-h-[26px] flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
                  <span className="w-[160px] shrink-0 sm:w-[200px]">
                    <LabelChip label={l} href={`${base}/issues?labels=${encodeURIComponent(l.name)}`} />
                  </span>
                  <span className="min-w-0 flex-1 basis-[140px] truncate text-[var(--mu)]">{l.description}</span>
                  <span className="hidden w-[64px] text-right text-[10px] text-[var(--mu)] sm:block">{labelHex(l.color)}</span>
                  {canEdit &&
                    (confirming === l.id ? (
                      <span className="flex items-center gap-2 text-[11px]">
                        <button type="button" className="text-[var(--er)] hover:underline" disabled={remove.isPending} onClick={() => remove.mutate(l)}>
                          confirm delete
                        </button>
                        <button type="button" className="text-[var(--mu)] hover:text-[var(--tx)]" onClick={() => setConfirming(null)}>
                          cancel
                        </button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-2.5 text-[11px]">
                        <button type="button" className="text-[var(--mu)] hover:text-[var(--tx)]" onClick={() => { update.reset(); setEditing(l.id); }}>
                          edit
                        </button>
                        <button type="button" className="text-[var(--mu)] hover:text-[var(--er)]" onClick={() => { remove.reset(); setConfirming(l.id); }}>
                          delete
                        </button>
                      </span>
                    ))}
                </div>
              ),
            )
          )}
          {remove.error && <p className="px-2.5 py-1.5 text-[var(--er)]">{remove.error.message}</p>}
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
      className="flex flex-wrap items-end gap-2 p-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(d);
      }}
    >
      <div className="w-full sm:w-[180px]">
        <label className="mb-0.5 block text-[10px] uppercase tracking-[.06em] text-[var(--mu)]" htmlFor="label-name">
          Name
        </label>
        <input id="label-name" autoFocus value={d.name} maxLength={100} onChange={(e) => setD({ ...d, name: e.target.value })} className={input} placeholder="bug" />
      </div>
      <div className="min-w-0 flex-1 basis-[200px]">
        <label className="mb-0.5 block text-[10px] uppercase tracking-[.06em] text-[var(--mu)]" htmlFor="label-desc">
          Description
        </label>
        <input id="label-desc" value={d.description} maxLength={500} onChange={(e) => setD({ ...d, description: e.target.value })} className={input} placeholder="Optional" />
      </div>
      <div>
        <label className="mb-0.5 block text-[10px] uppercase tracking-[.06em] text-[var(--mu)]" htmlFor="label-color">
          Color
        </label>
        <div className="flex items-center gap-1.5">
          <input
            type="color"
            aria-label="Pick color"
            value={isHexColor(d.color) ? labelHex(d.color).toLowerCase() : "#8d877a"}
            onChange={(e) => setD({ ...d, color: e.target.value })}
            className="h-[22px] w-[26px] cursor-pointer rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] p-0"
          />
          <input id="label-color" value={d.color} maxLength={7} onChange={(e) => setD({ ...d, color: e.target.value })} className={`${input} w-[72px]`} aria-invalid={!isHexColor(d.color)} />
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
