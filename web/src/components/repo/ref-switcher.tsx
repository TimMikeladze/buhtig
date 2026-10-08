import { Check, ChevronDown, GitBranch, Search, Tag as TagIcon } from "lucide-react";
import { btn } from "@/components/controls";
import { useMemo, useState } from "react";
import { AppLink } from "@/components/app-link";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { shortSha } from "@/lib/repo-paths";
import { cn } from "@/lib/utils";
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
        <button type="button" aria-label={`Switch branch or tag, current ${label}`} className={cn(btn, "max-w-[240px] px-2.5")}>
          {isTag ? <TagIcon className="text-[var(--mu)]" /> : <GitBranch className="text-[var(--mu)]" />}
          <span className="mono truncate text-[12.5px] font-semibold">{label}</span>
          <ChevronDown className="text-[var(--mu)]" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[300px] rounded-lg border-[var(--bd2)] p-0 shadow-[var(--shadow-pop)]">
        <div className="border-b border-[var(--bd)] px-3 pt-2.5 pb-2">
          <p className="mb-2 text-[13px] font-semibold">Switch branches or tags</p>
          <div className="flex h-7 items-center gap-2 rounded-md border border-[var(--bd2)] bg-[var(--bg)] px-2 focus-within:border-[var(--ac)]">
            <Search size={13} className="shrink-0 text-[var(--mu)]" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter branches and tags…"
              aria-label="Filter branches and tags"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--tx)] outline-none placeholder:text-[var(--mu)]"
            />
          </div>
        </div>
        <div className="max-h-[320px] overflow-y-auto p-1">
          {rows.map((r) => {
            const Icon = r.kind === "tag" ? TagIcon : GitBranch;
            const on = r.name === current;
            return (
              <AppLink
                key={`${r.kind}:${r.name}`}
                href={hrefFor(r.name)}
                onClick={() => setOpen(false)}
                className={cn("flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-[var(--tx)] hover:bg-[var(--hv)]", on && "bg-[var(--acb)] hover:bg-[var(--acb)]")}
              >
                <span className="flex w-3.5 shrink-0 justify-center">{on && <Check size={14} className="text-[var(--ac)]" />}</span>
                <Icon size={14} className="shrink-0 text-[var(--mu)]" />
                <span className="mono min-w-0 flex-1 truncate text-[12.5px]">{r.name}</span>
                {r.isDefault && <span className="shrink-0 rounded-full border border-[var(--bd2)] px-1.5 text-[11px] leading-[16px] text-[var(--mu)]">default</span>}
              </AppLink>
            );
          })}
          {empty && <p className="px-2.5 py-3 text-center text-[var(--mu)]">{branches.isLoading || tags.isLoading ? "Loading…" : "Nothing matches"}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
