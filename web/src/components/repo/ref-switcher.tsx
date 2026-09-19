import { GitBranch, Tag as TagIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { AppLink } from "@/components/app-link";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { shortSha } from "@/lib/repo-paths";
import { cn } from "@/lib/utils";
import { Dot } from "./bits";
import { useBranches, useTags } from "./use-repo";

interface RefSwitcherProps {
  owner: string;
  repo: string;
  /** The branch, tag or sha being viewed. */
  current: string;
  defaultBranch: string;
  /** Where choosing `ref` goes. */
  hrefFor: (ref: string) => string;
}

/** Branch/tag popover: filter box, branches then tags, current one highlighted. */
export function RefSwitcher({ owner, repo, current, defaultBranch, hrefFor }: RefSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const branches = useBranches(owner, repo);
  const tags = useTags(owner, repo);

  const isTag = !!tags.data?.some((t) => t.name === current) && !branches.data?.some((b) => b.name === current);
  const label = /^[0-9a-f]{40}$/.test(current) ? shortSha(current) : current;

  const { rows, empty } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const match = (name: string) => name.toLowerCase().includes(needle);
    const rows = [
      ...(branches.data ?? []).filter((b) => match(b.name)).map((b) => ({ name: b.name, kind: "branch" as const, isDefault: b.default })),
      ...(tags.data ?? []).filter((t) => match(t.name)).map((t) => ({ name: t.name, kind: "tag" as const, isDefault: false })),
    ];
    return { rows, empty: rows.length === 0 };
  }, [q, branches.data, tags.data]);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Switch branch or tag, current ${label}`}
          className="inline-flex h-[22px] max-w-[200px] items-center gap-[5px] rounded-[3px] border border-[var(--bd)] bg-[var(--pn)] px-2 whitespace-nowrap text-[var(--tx)] hover:bg-[var(--hd)]"
        >
          {isTag ? <TagIcon size={13} strokeWidth={1.5} className="shrink-0" /> : <GitBranch size={13} strokeWidth={1.5} className="shrink-0" />}
          <b className="truncate font-semibold">{label}</b>
          <span className="text-[var(--mu)]">▾</span>
        </button>
      </PopoverTrigger>
      <PopoverContent>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter branches and tags…"
          aria-label="Filter branches and tags"
          className="w-full border-b border-[var(--bd)] bg-transparent px-2.5 py-1 text-xs text-[var(--tx)] outline-none placeholder:text-[var(--mu)]"
        />
        <div className="max-h-[300px] overflow-y-auto">
          {rows.map((r) => (
            <AppLink
              key={`${r.kind}:${r.name}`}
              href={hrefFor(r.name)}
              onClick={() => setOpen(false)}
              className={cn(
                "flex items-center justify-between gap-2 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]",
                r.name === current && "bg-[var(--acb)]",
              )}
            >
              <span className={cn("flex min-w-0 items-center gap-[5px]", r.kind === "tag" ? "text-[var(--ac)]" : "text-[var(--tx)]")}>
                {r.isDefault && <Dot />}
                <span className="truncate">{r.name}</span>
              </span>
              <span className="shrink-0 text-[var(--mu)]">{r.isDefault ? "default" : r.kind === "tag" ? "tag" : ""}{r.name === current ? " ✓" : ""}</span>
            </AppLink>
          ))}
          {empty && <p className="px-2.5 py-2 text-[var(--mu)]">{branches.isLoading || tags.isLoading ? "Loading…" : "Nothing matches"}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
