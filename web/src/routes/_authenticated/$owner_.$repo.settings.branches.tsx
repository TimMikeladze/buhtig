import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { btn, btnPrimary, input, btnSm, btnSmDanger } from "@/components/controls";
import { GitBranch, Plus, Shield } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Pill } from "@/components/repo/bits";
import { repoKey } from "@/components/repo/use-repo";
import { ErrorLine, Field, SettingsSectionCard } from "@/components/settings/settings-layout";
import { api, repoPath } from "@/lib/api";
import type { BranchProtection } from "@/lib/types";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/settings/branches")({
  component: BranchesPage,
});

interface Rules {
  block_force_push: boolean;
  block_deletion: boolean;
  require_pr: boolean;
  required_approvals: number;
  require_codeowners: boolean;
}

const DEFAULTS: Rules = { block_force_push: true, block_deletion: true, require_pr: false, required_approvals: 0, require_codeowners: false };

function BranchesPage() {
  const { owner, repo: name } = Route.useParams();
  const qc = useQueryClient();
  const key = [...repoKey(owner, name), "branch-protections"];
  const list = useQuery({ queryKey: key, queryFn: () => api.get<BranchProtection[]>(repoPath(owner, name, "/branch-protections"), { query: { per_page: 100 } }) });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const create = useMutation({
    mutationFn: (v: Rules & { pattern: string }) => api.post<BranchProtection>(repoPath(owner, name, "/branch-protections"), v),
    onSuccess: async () => {
      await refresh();
      setCreating(false);
    },
  });
  const update = useMutation({
    mutationFn: ({ id, rules }: { id: number; rules: Rules }) => api.patch<BranchProtection>(repoPath(owner, name, `/branch-protections/${id}`), rules),
    onSuccess: async () => {
      await refresh();
      setEditing(null);
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(repoPath(owner, name, `/branch-protections/${id}`)),
    onSuccess: async () => {
      await refresh();
      setConfirming(null);
    },
  });
  const rows = list.data ?? [];

  return (
    <>
      {creating && (
        <SettingsSectionCard title="New protection rule" description="A pattern is a branch name or a glob such as release/*.">
          <RuleForm pattern="" rules={DEFAULTS} submitLabel="Create rule" busy={create.isPending} error={create.error} onSubmit={(pattern, rules) => create.mutate({ pattern, ...rules })} onCancel={() => setCreating(false)} />
        </SettingsSectionCard>
      )}
      <SettingsSectionCard
        title="Branch protection"
        description="Stop force pushes and deletions, and require reviews before merging."
        actions={
          !creating && (
            <button type="button" className={btnPrimary} onClick={() => { create.reset(); setCreating(true); }}>
              <Plus /> Add rule
            </button>
          )
        }
      >
        {list.error ? (
          <ErrorLine error={list.error} />
        ) : !list.data ? (
          <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={Shield} title="No protection rules" description="A pattern is a branch name or a glob such as release/*." />
        ) : (
          rows.map((p) =>
            editing === p.id ? (
              <div key={p.id} className="border-b border-[var(--bd)] last:border-b-0">
                <RuleForm pattern={p.pattern} rules={p} submitLabel="Save" busy={update.isPending} error={update.error} onSubmit={(_pattern, rules) => update.mutate({ id: p.id, rules })} onCancel={() => setEditing(null)} />
              </div>
            ) : (
              <div key={p.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--bd)] px-5 py-3 last:border-b-0">
                <span className="flex w-[160px] shrink-0 items-center gap-2">
                  <GitBranch size={14} className="shrink-0 text-[var(--mu)]" />
                  <code className="truncate font-semibold text-[var(--tx)]">{p.pattern}</code>
                </span>
                <span className="flex min-w-0 flex-1 basis-[180px] flex-wrap gap-1">
                  {p.block_force_push && <Pill>no force push</Pill>}
                  {p.block_deletion && <Pill>no deletion</Pill>}
                  {p.require_pr && <Pill>PR required</Pill>}
                  {p.required_approvals > 0 && <Pill>{p.required_approvals} {p.required_approvals === 1 ? "approval" : "approvals"}</Pill>}
                  {p.require_codeowners && <Pill>code owners</Pill>}
                </span>
                {confirming === p.id ? (
                  <span className="flex items-center gap-1.5">
                    <button type="button" className={btnSmDanger} disabled={remove.isPending} onClick={() => remove.mutate(p.id)}>
                      confirm delete
                    </button>
                    <button type="button" className={btnSm} onClick={() => setConfirming(null)}>
                      cancel
                    </button>
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5">
                    <button type="button" className={btnSm} onClick={() => { update.reset(); setEditing(p.id); }}>
                      edit
                    </button>
                    <button type="button" className={btnSmDanger} onClick={() => { remove.reset(); setConfirming(p.id); }}>
                      delete
                    </button>
                  </span>
                )}
              </div>
            ),
          )
        )}
        <ErrorLine error={remove.error} className="border-t border-[var(--bd)]" />
      </SettingsSectionCard>
    </>
  );
}

function Check({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: (v: boolean) => void; children: string }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-1.5">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-3.5 accent-[var(--ac)]" />
      {children}
    </label>
  );
}

interface RuleFormProps {
  /** Empty for a new rule; an existing rule's pattern is fixed. */
  pattern: string;
  rules: Rules;
  submitLabel: string;
  busy: boolean;
  error: Error | null;
  onSubmit: (pattern: string, rules: Rules) => void;
  onCancel: () => void;
}

function RuleForm({ pattern, rules, submitLabel, busy, error, onSubmit, onCancel }: RuleFormProps) {
  const isNew = pattern === "";
  const [p, setP] = useState(pattern);
  const [r, setR] = useState<Rules>({ block_force_push: rules.block_force_push, block_deletion: rules.block_deletion, require_pr: rules.require_pr, required_approvals: rules.required_approvals, require_codeowners: rules.require_codeowners });
  const valid = p.trim() !== "" && Number.isInteger(r.required_approvals) && r.required_approvals >= 0 && r.required_approvals <= 20;
  return (
    <form
      className="flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(p.trim(), r);
      }}
    >
      <Field id="prot-pattern" label="Branch pattern" hint={isNew ? "A branch name or a glob: main, release/*, **." : undefined} className="max-w-[320px]">
        <input id="prot-pattern" className={input} autoFocus={isNew} readOnly={!isNew} value={p} maxLength={200} placeholder="main" onChange={(e) => setP(e.target.value)} />
      </Field>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Check id="prot-force" checked={r.block_force_push} onChange={(v) => setR({ ...r, block_force_push: v })}>
          Block force pushes
        </Check>
        <Check id="prot-delete" checked={r.block_deletion} onChange={(v) => setR({ ...r, block_deletion: v })}>
          Block deletion
        </Check>
        <Check id="prot-pr" checked={r.require_pr} onChange={(v) => setR({ ...r, require_pr: v })}>
          Require a pull request
        </Check>
        <Check id="prot-codeowners" checked={r.require_codeowners} onChange={(v) => setR({ ...r, require_codeowners: v })}>
          Require code owners
        </Check>
      </div>
      <Field id="prot-approvals" label="Required approvals" className="w-[110px]">
        <input id="prot-approvals" type="number" min={0} max={20} className={input} value={r.required_approvals} onChange={(e) => setR({ ...r, required_approvals: e.target.value === "" ? NaN : Number(e.target.value) })} />
      </Field>
      <div className="flex items-center gap-2">
        <button type="button" className={btn} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className={btnPrimary} disabled={!valid || busy}>
          {submitLabel}
        </button>
      </div>
      <ErrorLine error={error} className="px-0" />
    </form>
  );
}
