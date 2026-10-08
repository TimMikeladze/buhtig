import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, GitCompareArrows } from "lucide-react";
import { btnPrimary, input } from "@/components/controls";
import { RepoBody } from "@/components/repo/repo-bar";
import { useBranches, useRepo } from "@/components/repo/use-repo";
import { compareHref } from "@/lib/pulls";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/compare/")({
  component: ComparePicker,
});

const select = `${input} mono cursor-pointer text-[12.5px]`;

/** `/compare` with no range: choose a base and a head branch. */
function ComparePicker() {
  const { owner, repo: name } = Route.useParams();
  const navigate = useNavigate();
  const { data: repo } = useRepo(owner, name);
  const branches = useBranches(owner, name);
  const [base, setBase] = useState<string | null>(null);
  const [head, setHead] = useState<string | null>(null);
  const names = (branches.data ?? []).map((b) => b.name);
  const baseName = base ?? repo?.default_branch ?? names[0] ?? "";
  const headName = head ?? names.find((n) => n !== baseName) ?? "";

  return (
    <RepoBody className="pt-6">
      <div className="mb-5">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-[-0.01em]">
          <GitCompareArrows size={20} className="text-[var(--mu)]" /> Compare changes
        </h1>
        <p className="mt-1 text-[13px] text-[var(--mu)]">Choose two branches to see what changed, then open a pull request.</p>
      </div>
      <form
        className="flex flex-wrap items-end gap-3 rounded-lg border border-[var(--bd)] bg-[var(--pn)] p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (baseName && headName) void navigate({ to: compareHref(owner, name, baseName, headName) as "/" });
        }}
      >
        <label className="flex min-w-[200px] flex-1 flex-col gap-1.5 text-xs font-medium text-[var(--mu)]">
          base
          <select aria-label="Base branch" value={baseName} onChange={(e) => setBase(e.target.value)} className={select}>
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <ArrowLeft size={16} className="mb-1.5 shrink-0 text-[var(--mu)]" aria-hidden />
        <label className="flex min-w-[200px] flex-1 flex-col gap-1.5 text-xs font-medium text-[var(--mu)]">
          compare
          <select aria-label="Head branch" value={headName} onChange={(e) => setHead(e.target.value)} className={select}>
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="submit" className={btnPrimary} disabled={!baseName || !headName || baseName === headName}>
          Compare
        </button>
      </form>
    </RepoBody>
  );
}
