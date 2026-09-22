import type { ReactNode } from "react";
import { AppLink, repoHref } from "@/components/app-link";
import { NotFound } from "@/components/not-found";
import { RepoBody } from "@/components/repo/repo-bar";
import { useRepo } from "@/components/repo/use-repo";
import { cn } from "@/lib/utils";

export type SettingsSection = "general" | "access" | "branches" | "hooks";

/** Which settings section a `/:owner/:repo/settings/...` path belongs to. */
export function sectionOf(pathname: string): SettingsSection {
  const seg = pathname.split("/")[4] ?? "";
  if (seg === "access" || seg === "branches" || seg === "hooks") return seg;
  return "general";
}

const SECTIONS: { id: SettingsSection; label: string; path: string }[] = [
  { id: "general", label: "General", path: "" },
  { id: "access", label: "Access", path: "/access" },
  { id: "branches", label: "Branches", path: "/branches" },
  { id: "hooks", label: "Webhooks", path: "/hooks" },
];

/** Settings frame: a section list beside (md) or above (mobile) the page. Only repo admins see it; everyone else gets the not-found page. */
export function SettingsLayout({ owner, repo, pathname, children }: { owner: string; repo: string; pathname: string; children: ReactNode }) {
  const { data } = useRepo(owner, repo);
  if (data && data.permission !== "admin" && data.raw_permission !== "admin") return <NotFound />;
  const active = sectionOf(pathname);
  const base = `${repoHref(owner, repo)}/settings`;
  return (
    <RepoBody className="pt-3">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:gap-3.5">
        <nav aria-label="Settings" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-[var(--bd)] md:w-[180px] md:flex-col md:gap-0 md:overflow-visible md:rounded md:border md:bg-[var(--pn)]">
          {SECTIONS.map((s) => (
            <AppLink
              key={s.id}
              href={base + s.path}
              aria-current={active === s.id ? "page" : undefined}
              className={cn(
                "whitespace-nowrap border-b-2 border-transparent px-2.5 py-[3px] text-[var(--mu)] hover:text-[var(--tx)] md:border-b md:border-l-2 md:border-b-[var(--bd)] md:border-l-transparent md:last:border-b-0",
                active === s.id && "border-b-[var(--ac)] font-semibold text-[var(--tx)] md:border-b-[var(--bd)] md:border-l-[var(--ac)] md:bg-[var(--acb)] md:last:border-b-0",
              )}
            >
              {s.label}
            </AppLink>
          ))}
        </nav>
        <div className="min-w-0 flex-1">{data ? children : null}</div>
      </div>
    </RepoBody>
  );
}

/** A labelled form field. */
export function Field({ id, label, hint, children, className }: { id: string; label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">
        {label}
      </label>
      {children}
      {hint && <p className="mt-0.5 text-[11px] text-[var(--mu)]">{hint}</p>}
    </div>
  );
}

/** Error line for a failed mutation or query. */
export function ErrorLine({ error, className }: { error: Error | null | undefined; className?: string }) {
  if (!error) return null;
  return <p role="alert" className={cn("px-2.5 py-1.5 text-[var(--er)]", className)}>{error.message}</p>;
}
