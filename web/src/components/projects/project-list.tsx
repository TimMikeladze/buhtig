import { ChevronRight, SquareKanban } from "lucide-react";
import { AppLink } from "@/components/app-link";
import { EmptyState } from "@/components/empty-state";
import { Pill } from "@/components/repo/bits";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Rows for a project list (org, repo or user scope). */
export function ProjectList({ projects }: { projects: Project[] }) {
  return (
    <>
      {projects.length === 0 && <EmptyState icon={SquareKanban} title="No projects yet" description="Projects are boards for planning issues and pull requests across columns." />}
      {projects.map((p) => (
        <AppLink key={p.id} href={`/projects/${p.id}`} className="group flex min-h-14 items-center gap-3 border-b border-[var(--bd)] px-4 py-2.5 last:border-b-0 hover:bg-[var(--hd)]">
          <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-[var(--bd)] bg-[var(--hd)] group-hover:bg-[var(--pn)]", p.state === "closed" ? "text-[var(--mu)]" : "text-[var(--ac)]")}>
            <SquareKanban size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-[14px] font-semibold text-[var(--tx)] group-hover:text-[var(--lk)]">{p.title}</span>
              {p.state === "closed" && <Pill>Closed</Pill>}
            </span>
            {p.short_description && <span className="mt-0.5 block truncate text-xs text-[var(--mu)]">{p.short_description}</span>}
          </span>
          <ChevronRight size={16} className="shrink-0 text-[var(--mu)] opacity-0 transition-opacity group-hover:opacity-100" />
        </AppLink>
      ))}
    </>
  );
}
