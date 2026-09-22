import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, Mail, Plus, Search, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { User } from "@/lib/types";
import { api } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { SESSION_KEY } from "@/lib/session";
import { Avatar } from "./avatar";
import { AppLink, ownerPath } from "./app-link";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "./theme-toggle";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";

interface AppShellProps {
  user: User;
  children: ReactNode;
}

/** App shell with top bar, navigation, and theme toggle. */
export function AppShell({ user, children }: AppShellProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const newMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const userMenuTriggerRef = useRef<HTMLButtonElement>(null);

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
      <header className="flex h-8 flex-shrink-0 items-center gap-3.5 border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 md:px-3.5">
        <Link to="/" className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--tx)]">
          <BrandIcon />
          buhtig
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-3.5 md:flex">
          <Link to="/" activeOptions={{ exact: true }} className="text-[var(--mu)] hover:text-[var(--tx)] [&.active]:font-semibold [&.active]:text-[var(--tx)]">
            Dashboard
          </Link>
          <AppLink href={ownerPath(user.username)} className="text-[var(--mu)] hover:text-[var(--tx)]">
            Repositories
          </AppLink>
        </nav>
        <JumpBox className="hidden md:flex" />

        <div className="ml-auto flex items-center gap-3.5 text-[var(--mu)]">
          <button
            type="button"
            className="inline-flex items-center hover:text-[var(--tx)] md:hidden"
            aria-label="Jump to repo or user"
            onClick={() => setSearchOpen((v) => !v)}
          >
            <Search size={14} strokeWidth={1.5} />
          </button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              ref={newMenuTriggerRef}
              className="inline-flex items-center gap-1 text-[var(--mu)] hover:text-[var(--tx)]"
              title="New repo or org"
            >
              <Plus size={13} strokeWidth={1.5} />
              <span className="hidden md:inline">New</span>
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="start" className="bg-[var(--pn)] border border-[var(--bd)] rounded shadow-lg">
            <DropdownMenu.Item asChild>
              <Link
                to="/new"
                className="flex px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
              >
                New repository
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="h-px bg-[var(--bd)] m-0" />
            <DropdownMenu.Item asChild>
              <Link
                to="/orgs/new"
                className="flex px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
              >
                New organization
              </Link>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>

        <ThemeToggle />

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              ref={userMenuTriggerRef}
              className="inline-flex items-center gap-[5px] text-[var(--tx)] hover:text-[var(--ac)]"
              title="User menu"
            >
              <Avatar username={user.username} className="size-[14px] text-[9px]" />
              <span className="hidden md:inline">{user.username}</span>
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className="bg-[var(--pn)] border border-[var(--bd)] rounded shadow-lg">
            <DropdownMenu.Item asChild>
              <Link
                to="/settings/account"
                className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
              >
                <Settings size={13} />
                Account and sessions
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild>
              <Link
                to="/settings/tokens"
                className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
              >
                <Settings size={13} />
                Personal access tokens
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild>
              <Link
                to="/invitations"
                className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
              >
                <Mail size={13} />
                Invitations
                {pendingInvitations > 0 && (
                  <span className="ml-auto rounded-[9px] border border-[var(--ac)] px-[6px] text-[10px] leading-[14px] text-[var(--ac)]">
                    {pendingInvitations}
                  </span>
                )}
              </Link>
            </DropdownMenu.Item>
            {user.is_admin && (
              <>
                <DropdownMenu.Separator className="h-px bg-[var(--bd)] m-0" />
                <DropdownMenu.Item asChild>
                  <Link
                    to="/admin/users"
                    className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
                  >
                    <Settings size={13} />
                    Admin users
                  </Link>
                </DropdownMenu.Item>
              </>
            )}
            <DropdownMenu.Separator className="h-px bg-[var(--bd)] m-0" />
            <DropdownMenu.Item asChild>
              <button
                onClick={() => logoutMutation.mutate()}
                disabled={logoutMutation.isPending}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[var(--er)] hover:bg-[var(--acb)] transition-colors cursor-pointer text-left"
              >
                <LogOut size={13} />
                Sign out
              </button>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
        </div>
      </header>
      {searchOpen && (
        <div className="border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 py-1.5 md:hidden">
          <JumpBox autoFocus className="flex max-w-none" />
        </div>
      )}

      <main className="flex-1 overflow-auto">{children}</main>
    </div>
  );
}

/** The bun mark from the design mockups. */
function BrandIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
      <ellipse cx="8" cy="9.5" rx="6.5" ry="5" fill="var(--ac)" />
      <circle cx="5.8" cy="9.5" r=".9" fill="var(--bg)" />
      <circle cx="10.2" cy="9.5" r=".9" fill="var(--bg)" />
    </svg>
  );
}

/** Jump box: `owner/repo` opens a repo, a bare name opens a user or org. `/` focuses it. */
function JumpBox({ className, autoFocus }: { className?: string; autoFocus?: boolean }) {
  const navigate = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (!ref.current || ref.current.offsetParent === null) return;
      e.preventDefault();
      ref.current.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = value.trim();
    if (!raw) return;
    // A word with spaces is a search, not a jump target.
    if (raw.includes(" ")) {
      setValue("");
      ref.current?.blur();
      void navigate({ to: "/search" as "/", search: { q: raw } as never });
      return;
    }
    const parts = raw.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    if (parts.length === 0) return;
    const to = "/" + parts.slice(0, 2).map(encodeURIComponent).join("/");
    setValue("");
    ref.current?.blur();
    void navigate({ to: to as "/" });
  };

  return (
    <form onSubmit={go} role="search" className={cn("min-w-0 max-w-[340px] flex-1 items-center gap-2 rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-2 py-px", className)}>
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoFocus={autoFocus}
        aria-label="Jump to repo or user"
        placeholder="Jump to repo, user…"
        className="min-w-0 flex-1 bg-transparent text-[var(--tx)] outline-none placeholder:text-[var(--mu)]"
      />
      <kbd className="rounded-[2px] border border-[var(--bd)] bg-[var(--hd)] px-1 text-[10px] text-[var(--mu)]">/</kbd>
    </form>
  );
}
