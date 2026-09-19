import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { btnPrimary } from "@/components/controls";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RepoBody } from "@/components/repo/repo-bar";
import { useBranches, useRepo } from "@/components/repo/use-repo";
import { compareHref } from "@/lib/pulls";

export const Route = createFileRoute("/_authenticated/$owner_/$repo/compare/")({
  component: ComparePicker,
});

const select = "h-[22px] min-w-0 flex-1 rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-1.5 text-[var(--tx)] outline-none focus:border-[var(--ac)]";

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
    <RepoBody className="pt-3">
      <Box>
        <BoxHeader>
          <b className="font-semibold text-[var(--tx)]">Compare branches</b>
        </BoxHeader>
        <form
          className="flex flex-wrap items-center gap-2 p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (baseName && headName) void navigate({ to: compareHref(owner, name, baseName, headName) as "/" });
          }}
        >
          <label className="flex min-w-[200px] flex-1 items-center gap-2 text-[var(--mu)]">
            base
            <select aria-label="Base branch" value={baseName} onChange={(e) => setBase(e.target.value)} className={select}>
              {names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label className="flex min-w-[200px] flex-1 items-center gap-2 text-[var(--mu)]">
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
      </Box>
    </RepoBody>
  );
}
