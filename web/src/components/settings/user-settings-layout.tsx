import { Link } from "@tanstack/react-router";
import { KeyRound, Mail, UserCog } from "lucide-react";
import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { container } from "@/components/repo/repo-bar";
import { cn } from "@/lib/utils";

type Section = "account" | "tokens";

const SECTIONS = [
  { id: "account", label: "Account and sessions", to: "/settings/account", icon: UserCog },
  { id: "tokens", label: "Access tokens", to: "/settings/tokens", icon: KeyRound },
] as const;

/** Personal settings frame: who you are, a section list, then the section's cards. */
export function UserSettingsLayout({ username, active, children }: { username: string; active: Section; children: ReactNode }) {
  return (
    <>
      <div className="border-b border-[var(--bd)] bg-[var(--pn)]">
        <div className={cn(container, "flex items-center gap-3 py-5")}>
          <Avatar username={username} size={40} />
          <div>
            <h1 className="text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">{username}</h1>
            <p className="text-[13px] text-[var(--mu)]">Your personal settings</p>
          </div>
        </div>
      </div>
      <div className={cn(container, "flex flex-col gap-5 py-6 md:flex-row md:items-start md:gap-8")}>
        <nav aria-label="Settings" className="-mx-1 flex shrink-0 gap-1 overflow-x-auto [scrollbar-width:none] md:sticky md:top-4 md:mx-0 md:w-[220px] md:flex-col md:gap-0.5">
          {SECTIONS.map((s) => {
            const on = s.id === active;
            return (
              <Link
                key={s.id}
                to={s.to}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "relative flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]",
                  on && "bg-[var(--hv)] font-semibold text-[var(--tx)] md:before:absolute md:before:top-1.5 md:before:bottom-1.5 md:before:-left-2 md:before:w-[3px] md:before:rounded-full md:before:bg-[var(--ac)]",
                )}
              >
                <s.icon size={15} aria-hidden />
                {s.label}
              </Link>
            );
          })}
          <Link to="/invitations" className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]">
            <Mail size={15} aria-hidden />
            Invitations
          </Link>
        </nav>
        <div className="min-w-0 max-w-3xl flex-1">{children}</div>
      </div>
    </>
  );
}
