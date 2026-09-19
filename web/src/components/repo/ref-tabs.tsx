import { AppLink } from "@/components/app-link";
import { cn } from "@/lib/utils";

/** Branches | Tags toggle at the top of either list. */
export function RefTabs({ owner, repo, active }: { owner: string; repo: string; active: "branches" | "tags" }) {
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const item = (id: "branches" | "tags", label: string) => (
    <AppLink
      href={`${base}/${id}`}
      className={cn("px-2 leading-[20px] text-[var(--mu)] hover:text-[var(--tx)]", active === id && "bg-[var(--hd)] font-semibold text-[var(--tx)]")}
    >
      {label}
    </AppLink>
  );
  return (
    <div className="flex h-[22px] overflow-hidden rounded-[3px] border border-[var(--bd)] bg-[var(--pn)] [&>*+*]:border-l [&>*+*]:border-[var(--bd)]">
      {item("branches", "Branches")}
      {item("tags", "Tags")}
    </div>
  );
}
