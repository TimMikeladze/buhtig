import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { User } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { RelativeTime } from "@/components/relative-time";

export const Route = createFileRoute("/_authenticated/admin/users")({
  component: AdminUsersPage,
});

function AdminUsersPage() {
  const { user: sessionUser } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [showNewForm, setShowNewForm] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);

  if (!sessionUser.is_admin) {
    return (
      <>
        <PageHeader title="Access Denied" />
        <div className="flex items-center justify-center min-h-96 bg-[var(--bg)]">
          <div className="text-center">
            <h1 className="text-lg font-semibold text-[var(--tx)] mb-2">403 Forbidden</h1>
            <p className="text-sm text-[var(--mu)]">You don't have permission to access this page.</p>
          </div>
        </div>
      </>
    );
  }

  const { data: users, isError: usersError } = useQuery({
    queryKey: ["admin:users"],
    queryFn: () => api.get<User[]>("/admin/users"),
  });

  const createUserMutation = useMutation({
    mutationFn: (data: { username: string; email: string; password: string; is_admin: boolean }) =>
      api.post<User>("/admin/users", data),
    onSuccess: () => {
      setUsername("");
      setEmail("");
      setPassword("");
      setIsAdmin(false);
      setShowNewForm(false);
      queryClient.invalidateQueries({ queryKey: ["admin:users"] });
    },
  });

  const handleCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    createUserMutation.mutate({ username, email, password, is_admin: isAdmin });
  };

  const getErrorMessage = () => {
    if (createUserMutation.error instanceof ApiError) {
      return createUserMutation.error.message;
    }
    return "Failed to create user";
  };

  return (
    <>
      <PageHeader
        title="Users"
        description="Manage users and admins"
      />
      <div className="max-w-4xl mx-auto p-3.5">
        {showNewForm ? (
          <div className="mb-6 border border-[var(--bd)] rounded p-4 bg-[var(--pn)]">
            <h2 className="text-sm font-semibold text-[var(--tx)] mb-4">Create new user</h2>
            <form onSubmit={handleCreateUser} className="space-y-3">
              <div>
                <label htmlFor="username" className="block text-xs font-semibold text-[var(--tx)] mb-1">
                  Username
                </label>
                <input
                  id="username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="john"
                  disabled={createUserMutation.isPending}
                  className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
                  required
                />
              </div>
              <div>
                <label htmlFor="email" className="block text-xs font-semibold text-[var(--tx)] mb-1">
                  Email
                </label>
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="john@example.com"
                  disabled={createUserMutation.isPending}
                  className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
                  required
                />
              </div>
              <div>
                <label htmlFor="password" className="block text-xs font-semibold text-[var(--tx)] mb-1">
                  Password
                </label>
                <input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  disabled={createUserMutation.isPending}
                  className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
                  required
                />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={isAdmin}
                  onChange={(e) => setIsAdmin(e.target.checked)}
                  disabled={createUserMutation.isPending}
                />
                <span className="text-[var(--tx)]">Administrator</span>
              </label>

              {createUserMutation.isError && (
                <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
                  {getErrorMessage()}
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={createUserMutation.isPending || !username.trim() || !email.trim() || !password.trim()}
                  className="px-3 py-1 text-xs font-semibold bg-[var(--ac)] text-[var(--bg)] rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
                >
                  {createUserMutation.isPending ? "Creating..." : "Create user"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewForm(false)}
                  disabled={createUserMutation.isPending}
                  className="px-3 py-1 text-xs font-semibold border border-[var(--bd)] text-[var(--tx)] rounded hover:bg-[var(--hd)] disabled:opacity-50 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="mb-6">
            <button
              onClick={() => setShowNewForm(true)}
              className="px-3 py-1 text-xs font-semibold bg-[var(--ac)] text-[var(--bg)] rounded hover:opacity-90 transition-opacity"
            >
              New user
            </button>
          </div>
        )}

        {usersError ? (
          <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded">
            Failed to load users
          </div>
        ) : users && users.length > 0 ? (
          <div className="border border-[var(--bd)] rounded-sm overflow-hidden">
            {users.map((user, index) => (
              <div
                key={user.id}
                className={`px-3 py-2.5 text-xs ${index !== users.length - 1 ? "border-b border-[var(--bd)]" : ""} hover:bg-[var(--hd)]`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex-1">
                    <div className="text-[var(--tx)] font-semibold">{user.username}</div>
                    <div className="text-[var(--mu)] text-xs mt-1">{user.email}</div>
                  </div>
                  <div className="flex items-center gap-2 text-[var(--mu)] text-xs">
                    {user.is_admin && <span className="px-2 py-0.5 bg-[var(--acb)] rounded text-[var(--tx)] font-semibold">Admin</span>}
                    <RelativeTime date={user.created_at} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No users yet"
            description="Create a user to get started"
            action={
              <button
                onClick={() => setShowNewForm(true)}
                className="text-xs text-[var(--ac)] hover:underline font-semibold"
              >
                Create user
              </button>
            }
          />
        )}
      </div>
    </>
  );
}
