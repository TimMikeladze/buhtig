import { Link, useNavigate } from "@tanstack/react-router";
import { Building2, ChevronDown, KeyRound, LogOut, Mail, Plus, Search, Settings, Shield, User as UserIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import type { User } from "@/lib/types";
import { api } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { SESSION_KEY } from "@/lib/session";
import { Avatar } from "./avatar";
import { AppLink, ownerPath } from "./app-link";
import { CommandPalette, usePaletteShortcut } from "./command-palette";
import { StickyToolbarProvider } from "./sticky-toolbar";
import { ThemeToggle } from "./theme-toggle";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

interface AppShellProps {
  user: User;
  children: ReactNode;
}

const iconButton =
  "relative inline-flex size-8 items-center justify-center rounded-md text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)] focus-visible:outline-2 focus-visible:outline-[var(--ring)]";
const navLink = "rounded-md px-2.5 py-1.5 text-[13px] font-medium text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]";

/** App shell: 48px top bar (brand, nav, ⌘K palette, create, invitations, theme, user) over the scrolling page. */
export function AppShell({ user, children }: AppShellProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  usePaletteShortcut(setPaletteOpen);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  // Org invitations have nowhere else to show up: buhtig sends no mail.
  const invitations = useQuery({
    queryKey: ["invitations"],
    queryFn: () => api.get<unknown[]>("/user/invitations"),
    staleTime: 60_000,
    retry: false,
  });
  const pendingInvitations = invitations.data?.length ?? 0;

  const logoutMutation = useMutation({
    mutationFn: async () => {
      await authClient.signOut();
    },
    onSuccess: async () => {
      // Mark the session gone so /login doesn't bounce back, leave the page, and only then drop
      // the cached data: clearing while pages are mounted would refetch and hit 401 redirects.
      queryClient.setQueryData(SESSION_KEY, null);
      await navigate({ to: "/login" });
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Could not sign out");
    },
  });

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg)]">
      <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center gap-1 border-b border-[var(--bd)] bg-[color-mix(in_srgb,var(--pn)_88%,transparent)] px-3 backdrop-blur-md md:gap-2 md:px-5">
        <Link to="/" className="mr-1 flex items-center gap-2 rounded-md px-1 py-1 text-[15px] font-semibold tracking-[-0.01em] text-[var(--tx)] md:mr-2">
          <BrandIcon />
          buhtig
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
          <Link to="/" activeOptions={{ exact: true }} className={`${navLink} [&.active]:text-[var(--tx)]`}>
            Dashboard
          </Link>
          <AppLink href={ownerPath(user.username)} className={navLink}>
            Repositories
          </AppLink>
          <Link to="/search" search={{ q: "" } as never} className={`${navLink} [&.active]:text-[var(--tx)]`}>
            Explore
          </Link>
        </nav>

        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="ml-auto hidden h-8 w-[min(340px,32vw)] items-center gap-2 rounded-md border border-[var(--bd2)] bg-[var(--bg)] px-2.5 text-[13px] text-[var(--mu)] transition-colors hover:border-[var(--mu)] md:flex lg:ml-4 lg:mr-auto"
          aria-label="Open command palette"
        >
          <Search size={14} />
          <span className="flex-1 text-left">Search or jump to…</span>
          <kbd>{isMac ? "⌘" : "Ctrl"}</kbd>
          <kbd>K</kbd>
        </button>

        <div className="ml-auto flex items-center gap-0.5 md:ml-2">
          <button type="button" className={`${iconButton} md:hidden`} aria-label="Search or jump to" onClick={() => setPaletteOpen(true)}>
            <Search size={16} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={`${iconButton} w-auto gap-0.5 px-1.5`} aria-label="Create new">
                <Plus size={16} />
                <ChevronDown size={12} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem asChild>
                <Link to="/new">
                  <Plus /> New repository
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/orgs/new">
                  <Building2 /> New organization
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Link to="/invitations" className={iconButton} aria-label={pendingInvitations > 0 ? `${pendingInvitations} pending invitations` : "Invitations"} title="Invitations">
            <Mail size={16} />
            {pendingInvitations > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-[var(--ac)] ring-2 ring-[var(--pn)]" />}
          </Link>

          <ThemeToggle className={iconButton} />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="ml-1 inline-flex items-center rounded-full focus-visible:outline-2 focus-visible:outline-[var(--ring)]" aria-label="User menu">
                <Avatar username={user.username} size={28} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel className="flex items-center gap-2.5 py-2">
                <Avatar username={user.username} size={32} />
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-semibold">{user.username}</span>
                  <span className="block truncate text-xs font-normal text-[var(--mu)]">{user.email}</span>
                </span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <AppLink href={ownerPath(user.username)}>
                  <UserIcon /> Your repositories
                </AppLink>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/settings/account">
                  <Settings /> Account and sessions
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/settings/tokens">
                  <KeyRound /> Access tokens
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/invitations">
                  <Mail /> Invitations
                  {pendingInvitations > 0 && (
                    <span className="ml-auto rounded-full bg-[var(--acb)] px-1.5 text-[11px] font-semibold text-[var(--ac)]">{pendingInvitations}</span>
                  )}
                </Link>
              </DropdownMenuItem>
              {user.is_admin && (
                <DropdownMenuItem asChild>
                  <Link to="/admin/users">
                    <Shield /> Admin: users
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={logoutMutation.isPending} onSelect={() => logoutMutation.mutate()}>
                <LogOut /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <CommandPalette user={user} open={paletteOpen} onOpenChange={setPaletteOpen} />
      {/* scroll-pt keeps #anchors clear of the sticky toolbar. */}
      <main ref={mainRef} className="flex-1 scroll-pt-16 overflow-auto">
        <StickyToolbarProvider scrollRef={mainRef}>{children}</StickyToolbarProvider>
      </main>
    </div>
  );
}

/** The bun mark. */
function BrandIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
      <ellipse cx="8" cy="9.4" rx="6.6" ry="5.1" fill="var(--ac)" />
      <path d="M3.4 7.2c1.4-1 3-1.5 4.6-1.5s3.2.5 4.6 1.5" stroke="var(--bg)" strokeOpacity=".35" strokeWidth=".7" fill="none" strokeLinecap="round" />
      <circle cx="5.8" cy="9.8" r=".9" fill="var(--bg)" />
      <circle cx="10.2" cy="9.8" r=".9" fill="var(--bg)" />
    </svg>
  );
}
