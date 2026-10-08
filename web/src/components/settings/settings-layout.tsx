import type { ReactNode } from "react";
import { Settings, Shield, Users, Webhook } from "lucide-react";
import type { LucideIcon } from "lucide-react";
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

const SECTIONS: { id: SettingsSection; label: string; path: string; icon: LucideIcon }[] = [
  { id: "general", label: "General", path: "", icon: Settings },
  { id: "access", label: "Collaborators and teams", path: "/access", icon: Users },
  { id: "branches", label: "Branch protection", path: "/branches", icon: Shield },
  { id: "hooks", label: "Webhooks", path: "/hooks", icon: Webhook },
];

/** Settings frame: a section list beside (md) or above (mobile) the page. Only repo admins see it; everyone else gets the not-found page. */
export function SettingsLayout({ owner, repo, pathname, children }: { owner: string; repo: string; pathname: string; children: ReactNode }) {
  const { data } = useRepo(owner, repo);
  if (data && data.permission !== "admin" && data.raw_permission !== "admin") return <NotFound />;
  const active = sectionOf(pathname);
  const base = `${repoHref(owner, repo)}/settings`;
  return (
    <RepoBody className="pt-6">
      <div className="flex flex-col gap-5 md:flex-row md:items-start md:gap-8">
        <nav aria-label="Settings" className="-mx-1 flex shrink-0 gap-1 overflow-x-auto [scrollbar-width:none] md:sticky md:top-4 md:mx-0 md:w-[220px] md:flex-col md:gap-0.5">
          {SECTIONS.map((s) => {
            const on = active === s.id;
            return (
              <AppLink
                key={s.id}
                href={base + s.path}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "relative flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]",
                  on && "bg-[var(--hv)] font-semibold text-[var(--tx)] md:before:absolute md:before:top-1.5 md:before:bottom-1.5 md:before:-left-2 md:before:w-[3px] md:before:rounded-full md:before:bg-[var(--ac)]",
                )}
              >
                <s.icon size={15} className={on ? "text-[var(--tx)]" : "text-[var(--mu)]"} aria-hidden />
                {s.label}
              </AppLink>
            );
          })}
        </nav>
        <div className="min-w-0 flex-1">{data ? children : null}</div>
      </div>
    </RepoBody>
  );
}

/** A settings card: title and description over the form or list it holds. `danger` gives it the red border. */
export function SettingsSectionCard({
  title,
  description,
  actions,
  danger,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  danger?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mb-6 overflow-hidden rounded-lg border bg-[var(--pn)]", danger ? "border-[color-mix(in_srgb,var(--er)_45%,var(--bd))]" : "border-[var(--bd)]", className)}>
      <header className={cn("flex flex-wrap items-start gap-3 border-b px-5 py-4", danger ? "border-[color-mix(in_srgb,var(--er)_30%,var(--bd))]" : "border-[var(--bd)]")}>
        <div className="min-w-0 flex-1">
          <h2 className={cn("text-[15px] font-semibold", danger ? "text-[var(--er)]" : "text-[var(--tx)]")}>{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-[var(--mu)]">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

/** A labelled form field. */
export function Field({ id, label, hint, children, className }: { id: string; label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs text-[var(--mu)]">{hint}</p>}
    </div>
  );
}

/** Error line for a failed mutation or query. */
export function ErrorLine({ error, className }: { error: Error | null | undefined; className?: string }) {
  if (!error) return null;
  return <p role="alert" className={cn("px-3 py-2 text-[13px] text-[var(--er)]", className)}>{error.message}</p>;
}
