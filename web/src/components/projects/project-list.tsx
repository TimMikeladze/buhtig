import { AppLink } from "@/components/app-link";
import type { Project } from "@/lib/types";

/** Rows for a project list (org, repo or user scope). */
export function ProjectList({ projects }: { projects: Project[] }) {
  return (
    <>
      {projects.length === 0 && <p className="px-2.5 py-3 text-[var(--mu)]">No projects yet.</p>}
      {projects.map((p) => (
        <AppLink key={p.id} href={`/projects/${p.id}`} className="flex min-h-6 items-center gap-3 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 hover:bg-[var(--hd)]">
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold text-[var(--lk)]">{p.title}</span>
            {p.short_description && <span className="text-[var(--mu)]"> {p.short_description}</span>}
          </span>
          <span className="shrink-0 text-[11px] text-[var(--mu)]">{p.state === "closed" ? "closed" : "open"}</span>
        </AppLink>
      ))}
    </>
  );
}
