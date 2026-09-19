import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, Plus, Settings } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { User } from "@/lib/types";
import { api } from "@/lib/api";
import { Avatar } from "./avatar";
import { ThemeToggle } from "./theme-toggle";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  const userMenuTriggerRef = useRef<HTMLButtonElement>(null);

  const logoutMutation = useMutation({
    mutationFn: () => api.delete("/session"),
    onSuccess: () => {
      queryClient.clear();
      void navigate({ to: "/login" });
    },
  });

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg)]">
      <header className="h-8 border-b border-[var(--bd)] bg-[var(--hd)] flex items-center px-3.5 gap-3.5 flex-shrink-0">
        <Link to="/" className="font-semibold text-[var(--tx)] text-sm hover:text-[var(--ac)]">
          bunhub
        </Link>

        <div className="flex-1" />

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              ref={newMenuTriggerRef}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[var(--tx)] hover:bg-[var(--bd)] rounded transition-colors"
              title="New repo or org"
            >
              <Plus size={13} />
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
              className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[var(--mu)] hover:text-[var(--tx)] hover:bg-[var(--bd)] rounded transition-colors"
              title="User menu"
            >
              <Avatar username={user.username} className="w-4 h-4" />
              <span>{user.username}</span>
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className="bg-[var(--pn)] border border-[var(--bd)] rounded shadow-lg">
            <DropdownMenu.Item asChild>
              <Link
                to="/settings/tokens"
                className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--tx)] hover:bg-[var(--acb)] transition-colors cursor-pointer"
              >
                <Settings size={13} />
                Personal access tokens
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
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[var(--er)] hover:bg-[var(--acb)] transition-colors cursor-pointer text-left"
              >
                <LogOut size={13} />
                Sign out
              </button>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </header>

      <main className="flex-1 overflow-auto">{children}</main>
    </div>
  );
}
