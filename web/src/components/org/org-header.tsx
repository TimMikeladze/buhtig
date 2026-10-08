import type { ReactNode } from "react";
import { BookMarked, Building2, FolderKanban, Settings, User, Users, UsersRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { AppLink, ownerPath } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { Pill } from "@/components/repo/bits";
import { CollapsibleHeader, CompactBar, CompactTitle, useInCompactBar } from "@/components/sticky-toolbar";
import { container } from "@/components/repo/repo-bar";
import { cn } from "@/lib/utils";
import type { OrgRole } from "@/lib/types";
import { useOrgRole } from "./use-org";

export type OrgTab = "repos" | "people" | "teams" | "projects" | "settings";

export const orgHref = (org: string, rest = "") => `/orgs/${encodeURIComponent(org)}${rest}`;

interface OrgHeaderProps {
  org: string;
  description?: string;
  active: OrgTab;
  /** Signed-in username, to work out whether the People, Teams and Settings tabs apply. */
  me: string;
}

/** Context header of an org: name, description, and tabs. People and Teams show to members, Settings to owners. */
export function OrgHeader({ org, description, active, me }: OrgHeaderProps) {
  const { role } = useOrgRole(org, me);
  return (
    <Header title={org} kind="org" description={description} avatar={org} meta={role ? <RolePill role={role} /> : undefined}>
      <Tab href={ownerPath(org)} on={active === "repos"} icon={BookMarked}>
        Repositories
      </Tab>
      {role && (
        <>
          <Tab href={orgHref(org, "/people")} on={active === "people"} icon={Users}>
            People
          </Tab>
          <Tab href={orgHref(org, "/teams")} on={active === "teams"} icon={UsersRound}>
            Teams
          </Tab>
          <Tab href={orgHref(org, "/projects")} on={active === "projects"} icon={FolderKanban}>
            Projects
          </Tab>
        </>
      )}
      {role === "owner" && (
        <Tab href={orgHref(org, "/settings")} on={active === "settings"} icon={Settings}>
          Settings
        </Tab>
      )}
    </Header>
  );
}

/** Profile header shared by user and org pages: large avatar, name, kind, description, then icon tabs. */
export function Header({
  title,
  kind,
  description,
  avatar,
  meta,
  children,
}: {
  title: string;
  kind: string;
  description?: string;
  avatar: string;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  const org = kind === "org";
  const KindIcon = org ? Building2 : User;
  const compact = (
    <CompactBar>
      <Avatar username={avatar} size={24} square={org} />
      <CompactTitle className="shrink-0">{title}</CompactTitle>
      <nav aria-label={`${org ? "Organization" : "User"} (compact)`} className="ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {children}
      </nav>
    </CompactBar>
  );
  return (
    <CollapsibleHeader compact={compact} className="border-b border-[var(--bd)] bg-[var(--pn)]">
      <div className={cn(container, "pt-6")}>
        <div className="flex items-center gap-4">
          <Avatar username={avatar} size={64} square={org} className="ring-1 ring-[var(--bd)] ring-offset-2 ring-offset-[var(--pn)]" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 truncate text-2xl font-semibold tracking-[-0.015em] text-[var(--tx)]">{title}</h1>
              <Pill className="shrink-0 gap-1 capitalize">
                <KindIcon size={11} />
                {org ? "Organization" : "User"}
              </Pill>
              {meta}
            </div>
            {description ? <p className="mt-1 text-sm text-[var(--mu)]">{description}</p> : <p className="mt-1 text-sm text-[var(--mu)]">@{title}</p>}
          </div>
        </div>
        <nav aria-label={org ? "Organization" : "User"} className="-mx-4 mt-5 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] md:-mx-6 md:px-6">
          {children}
        </nav>
      </div>
    </CollapsibleHeader>
  );
}

export function Tab({ href, on, icon: Icon, children }: { href: string; on: boolean; icon?: LucideIcon; children: ReactNode }) {
  if (useInCompactBar()) {
    return (
      <AppLink
        href={href}
        aria-current={on ? "page" : undefined}
        className={cn("flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)]", on && "bg-[var(--hv)] font-medium text-[var(--tx)]")}
      >
        {Icon && <Icon size={14} aria-hidden />}
        <span className={cn("hidden md:inline", on && "inline")}>{children}</span>
      </AppLink>
    );
  }
  return (
    <AppLink
      href={href}
      aria-current={on ? "page" : undefined}
      className={cn(
        "relative flex shrink-0 items-center whitespace-nowrap px-1 pt-1 pb-2.5 text-[13px] text-[var(--mu)] transition-colors hover:text-[var(--tx)]",
        "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full",
        on && "font-semibold text-[var(--tx)] after:bg-[var(--ac)]",
      )}
    >
      <span className="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-[var(--hv)]">
        {Icon && <Icon size={15} className="shrink-0 text-[var(--mu)]" aria-hidden />}
        {children}
      </span>
    </AppLink>
  );
}

export function RolePill({ role }: { role: OrgRole }) {
  return <Pill className={cn("capitalize", role === "owner" && "border-[var(--ac)] bg-[var(--acb)] text-[var(--ac)]")}>{role}</Pill>;
}

/** Page body in the content column, under the headers. */
export function OrgBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(container, "py-6", className)}>{children}</div>;
}

/** Label above a form field. */
export function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]" htmlFor={htmlFor}>
      {children}
    </label>
  );
}

export const selectClass =
  "h-7 cursor-pointer rounded-md border border-[var(--bd2)] bg-[var(--pn)] px-2 text-[13px] text-[var(--tx)] outline-none transition-colors focus:border-[var(--ac)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--ac)_22%,transparent)]";
