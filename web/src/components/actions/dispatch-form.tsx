import { useState } from "react";
import { btn, btnSmPrimary, input } from "@/components/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { InputSpec, WorkflowSummary } from "./use-actions";
import { useDispatch } from "./use-actions";

/** The value a field starts at: the declared default, else something sensible for its type. */
function initial(spec: InputSpec): string {
  if (spec.default !== undefined) return spec.default;
  if (spec.type === "boolean") return "false";
  if (spec.type === "choice") return spec.options?.[0] ?? "";
  return "";
}

/**
 * "Run workflow": `workflow_dispatch` from the browser. The fields are the ones the workflow
 * declares — the server validates them again, so this form is a convenience and not the check.
 */
export function DispatchForm({ owner, repo, workflows, defaultBranch }: { owner: string; repo: string; workflows: WorkflowSummary[]; defaultBranch: string }) {
  const dispatchable = workflows.filter((workflow) => workflow.dispatch !== null);
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const selected = dispatchable.find((workflow) => workflow.path === path) ?? dispatchable[0];

  if (dispatchable.length === 0 || !selected) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={btnSmPrimary}>Run workflow</PopoverTrigger>
      <PopoverContent align="end" className="w-[320px] p-2.5">
        {/* Keyed by the workflow: its defaults are the form's starting values, and they only exist
            once the listing has loaded, so the fields are built when the popover opens. */}
        <Fields
          key={selected.path}
          owner={owner}
          repo={repo}
          workflow={selected}
          others={dispatchable}
          defaultBranch={defaultBranch}
          onPick={setPath}
          onDone={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

function Fields({
  owner,
  repo,
  workflow,
  others,
  defaultBranch,
  onPick,
  onDone,
}: {
  owner: string;
  repo: string;
  workflow: WorkflowSummary;
  others: WorkflowSummary[];
  defaultBranch: string;
  onPick: (path: string) => void;
  onDone: () => void;
}) {
  const specs = workflow.dispatch ?? {};
  const [ref, setRef] = useState(defaultBranch);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, initial(spec)])));
  const dispatch = useDispatch(owner, repo);

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        dispatch.mutate(
          { workflow: workflow.path.split("/").pop() ?? workflow.path, ref: ref.trim(), inputs: typedValues(specs, values) },
          { onSuccess: onDone },
        );
      }}
    >
      {others.length > 1 && (
        <label className="block">
          <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">Workflow</span>
          <select className={input} value={workflow.path} onChange={(event) => onPick(event.target.value)}>
            {others.map((option) => (
              <option key={option.path} value={option.path}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="block">
        <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">Use branch or tag</span>
        <input className={input} value={ref} onChange={(event) => setRef(event.target.value)} placeholder={defaultBranch} />
      </label>

      {Object.entries(specs).map(([name, spec]) => (
        <label key={name} className="block">
          <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">
            {name}
            {spec.required && <span className="text-[var(--er)]"> *</span>}
          </span>
          {spec.type === "choice" ? (
            <select className={input} value={values[name] ?? ""} onChange={(event) => setValues({ ...values, [name]: event.target.value })}>
              {(spec.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : spec.type === "boolean" ? (
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--mu)]">
              <input
                type="checkbox"
                className="size-3 accent-[var(--ac)]"
                checked={values[name] === "true"}
                onChange={(event) => setValues({ ...values, [name]: String(event.target.checked) })}
              />
              {spec.description ?? "true"}
            </span>
          ) : (
            <input
              className={input}
              inputMode={spec.type === "number" ? "numeric" : "text"}
              value={values[name] ?? ""}
              placeholder={spec.description ?? ""}
              onChange={(event) => setValues({ ...values, [name]: event.target.value })}
            />
          )}
          {spec.description && spec.type !== "boolean" && <span className="mt-0.5 block text-[11px] text-[var(--mu)]">{spec.description}</span>}
        </label>
      ))}

      {dispatch.error && <p className="text-[11px] text-[var(--er)]">{dispatch.error.message}</p>}

      <div className="mt-1 flex items-center gap-2">
        <button type="submit" className={btnSmPrimary} disabled={dispatch.isPending || !ref.trim()}>
          {dispatch.isPending ? "Starting…" : "Run workflow"}
        </button>
        <button type="button" className={btn} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Sends each input as the type the workflow declared, so the server sees a number as a number. */
function typedValues(specs: Record<string, InputSpec>, values: Record<string, string>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [name, spec] of Object.entries(specs)) {
    const value = values[name];
    if (value === undefined || value === "") continue;
    out[name] = spec.type === "number" ? Number(value) : spec.type === "boolean" ? value === "true" : value;
  }
  return out;
}
