import type { ReactNode } from "react";
import { AppLink, ownerPath } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { Pill } from "@/components/repo/bits";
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
    <Header title={org} kind="org" description={description} avatar={org}>
      <Tab href={ownerPath(org)} on={active === "repos"}>
        Repositories
      </Tab>
      {role && (
        <>
          <Tab href={orgHref(org, "/people")} on={active === "people"}>
            People
          </Tab>
          <Tab href={orgHref(org, "/teams")} on={active === "teams"}>
            Teams
          </Tab>
          <Tab href={orgHref(org, "/projects")} on={active === "projects"}>
            Projects
          </Tab>
        </>
      )}
      <span className="flex-1" />
      {role === "owner" && (
        <Tab href={orgHref(org, "/settings")} on={active === "settings"}>
          Settings
        </Tab>
      )}
    </Header>
  );
}

/** Context header shared by user and org pages. */
export function Header({ title, kind, description, avatar, children }: { title: string; kind: string; description?: string; avatar: string; children?: ReactNode }) {
  return (
    <div className="border-b border-[var(--bd)] bg-[var(--pn)] px-2.5 pt-2 md:px-3.5 md:pt-2.5">
      <div className="flex items-center gap-2 text-sm md:text-[15px]">
        <Avatar username={avatar} className="size-[14px] shrink-0 text-[9px]" />
        <h1 className="min-w-0 truncate text-sm font-semibold text-[var(--tx)] md:text-[15px]">{title}</h1>
        <Pill className="shrink-0">{kind}</Pill>
        {description && <span className="hidden min-w-0 truncate text-[11px] text-[var(--mu)] md:inline">{description}</span>}
      </div>
      {description && <p className="mt-1 truncate text-[11px] text-[var(--mu)] md:hidden">{description}</p>}
      <nav aria-label={kind === "org" ? "Organization" : "User"} className="-mx-2.5 mt-2 flex gap-0.5 overflow-x-auto px-2.5 md:-mx-3.5 md:px-3.5">
        {children}
      </nav>
    </div>
  );
}

export function Tab({ href, on, children }: { href: string; on: boolean; children: ReactNode }) {
  return (
    <AppLink
      href={href}
      aria-current={on ? "page" : undefined}
      className={cn(
        "whitespace-nowrap border-b-2 border-transparent px-2.5 py-[5px] text-[var(--mu)] hover:text-[var(--tx)]",
        on && "border-[var(--ac)] font-semibold text-[var(--tx)]",
      )}
    >
      {children}
    </AppLink>
  );
}

export function RolePill({ role }: { role: OrgRole }) {
  return <Pill className={role === "owner" ? "border-[var(--ac)] text-[var(--ac)]" : undefined}>{role}</Pill>;
}

/** Page body padding matching the headers. */
export function OrgBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("p-2.5 md:p-3.5", className)}>{children}</div>;
}

/** A small uppercase label above a form field. */
export function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]" htmlFor={htmlFor}>
      {children}
    </label>
  );
}

export const selectClass =
  "h-[22px] rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-1 text-[var(--tx)] outline-none focus:border-[var(--ac)]";
