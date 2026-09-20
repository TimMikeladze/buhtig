import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { KeyRound, ShieldOff, ShieldCheck, Trash2, UserX, UserCheck } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { User } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { NotFound } from "@/components/not-found";
import { EmptyState } from "@/components/empty-state";
import { RelativeTime } from "@/components/relative-time";
import { btn, btnPrimary, btnSm, btnSmDanger, input } from "@/components/controls";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";

export const Route = createFileRoute("/_authenticated/admin/users")({
  component: AdminUsersPage,
});

const USERS_KEY = ["admin:users"] as const;

function AdminUsersPage() {
  const { user: sessionUser } = Route.useRouteContext();
  // The server decides too (403); non-admins just see the not-found page.
  return sessionUser.is_admin ? <AdminUsers me={sessionUser} /> : <NotFound />;
}

function AdminUsers({ me }: { me: User }) {
  const qc = useQueryClient();
  const [showNewForm, setShowNewForm] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [resetting, setResetting] = useState<string>();
  const [newPassword, setNewPassword] = useState("");
  const [notice, setNotice] = useState<string>();

  const { data: users, isError: usersError } = useQuery({
    queryKey: USERS_KEY,
    queryFn: () => api.get<User[]>("/admin/users"),
  });

  const after = async (message?: string) => {
    setNotice(message);
    await qc.invalidateQueries({ queryKey: USERS_KEY });
  };

  const createUser = useMutation({
    mutationFn: (data: { username: string; email: string; password: string; is_admin: boolean }) => api.post<User>("/admin/users", data),
    onSuccess: async (user) => {
      setUsername("");
      setEmail("");
      setPassword("");
      setIsAdmin(false);
      setShowNewForm(false);
      await after(`Created ${user.username}.`);
    },
  });

  const patchUser = useMutation({
    mutationFn: (v: { username: string; body: { is_admin?: boolean; banned?: boolean } }) => api.patch<User>(`/admin/users/${v.username}`, v.body),
    onSuccess: (user) => after(`Updated ${user.username}.`),
    onError: (e) => setNotice(e instanceof ApiError ? e.message : "Failed"),
  });

  const resetPassword = useMutation({
    mutationFn: (v: { username: string; password: string }) => api.post(`/admin/users/${v.username}/password`, { password: v.password }),
    onSuccess: async (_r, v) => {
      setResetting(undefined);
      setNewPassword("");
      await after(`Set a new password for ${v.username}; their sessions were signed out.`);
    },
    onError: (e) => setNotice(e instanceof ApiError ? e.message : "Failed"),
  });

  const deleteUser = useMutation({
    mutationFn: (name: string) => api.delete(`/admin/users/${name}`),
    onSuccess: (_r, name) => after(`Deleted ${name} and the repos they owned.`),
    onError: (e) => setNotice(e instanceof ApiError ? e.message : "Failed"),
  });

  const confirmDelete = (name: string) => {
    if (window.confirm(`Delete ${name}? Their repos are deleted too. Issues and comments stay, authored by a ghost.`)) deleteUser.mutate(name);
  };

  return (
    <>
      <PageHeader title="Users" description="Create users, grant and remove admin, ban, reset passwords" />
      <div className="mx-auto max-w-4xl p-3.5 text-xs">
        {notice && <p className="mb-2 text-[var(--mu)]">{notice}</p>}

        {showNewForm ? (
          <Box>
            <BoxHeader>New user</BoxHeader>
            <form
              className="space-y-2 p-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                createUser.mutate({ username, email, password, is_admin: isAdmin });
              }}
            >
              <div>
                <label htmlFor="username" className="mb-1 block font-semibold text-[var(--tx)]">
                  Username
                </label>
                <input id="username" className={input} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="john" required />
              </div>
              <div>
                <label htmlFor="email" className="mb-1 block font-semibold text-[var(--tx)]">
                  Email
                </label>
                <input id="email" type="email" className={input} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="john@example.com" required />
              </div>
              <div>
                <label htmlFor="password" className="mb-1 block font-semibold text-[var(--tx)]">
                  Password
                </label>
                <input id="password" type="password" className={input} value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
              </div>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />
                <span className="text-[var(--tx)]">Administrator</span>
              </label>
              {createUser.isError && (
                <p role="alert" className="text-[var(--er)]">
                  {createUser.error instanceof ApiError ? createUser.error.message : "Failed to create user"}
                </p>
              )}
              <div className="flex gap-2">
                <button type="submit" className={btnPrimary} disabled={createUser.isPending}>
                  {createUser.isPending ? "Creating…" : "Create user"}
                </button>
                <button type="button" className={btn} onClick={() => setShowNewForm(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </Box>
        ) : (
          <button type="button" className={`${btnPrimary} mb-3`} onClick={() => setShowNewForm(true)}>
            New user
          </button>
        )}

        {usersError ? (
          <p className="text-[var(--er)]">Failed to load users</p>
        ) : users && users.length > 0 ? (
          <Box>
            {users.map((user) => (
              <div key={user.id} className="border-b border-[var(--bd)] px-2.5 py-2 last:border-b-0 hover:bg-[var(--hd)]">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[var(--tx)]">
                      {user.username} {user.id === me.id && <span className="text-[var(--mu)]">(you)</span>}
                    </div>
                    <div className="text-[var(--mu)]">{user.email}</div>
                  </div>
                  {user.is_admin && <Pill className="border-[var(--ac)] text-[var(--ac)]">admin</Pill>}
                  {user.banned && <Pill className="border-[var(--er)] text-[var(--er)]">banned</Pill>}
                  <span className="text-[var(--mu)]">
                    <RelativeTime date={user.created_at} />
                  </span>
                </div>
                {user.id !== me.id && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className={btnSm}
                      onClick={() => patchUser.mutate({ username: user.username, body: { is_admin: !user.is_admin } })}
                      disabled={patchUser.isPending}
                    >
                      {user.is_admin ? <ShieldOff size={11} /> : <ShieldCheck size={11} />}
                      {user.is_admin ? "Remove admin" : "Make admin"}
                    </button>
                    <button
                      type="button"
                      className={btnSm}
                      onClick={() => patchUser.mutate({ username: user.username, body: { banned: !user.banned } })}
                      disabled={patchUser.isPending}
                    >
                      {user.banned ? <UserCheck size={11} /> : <UserX size={11} />}
                      {user.banned ? "Unban" : "Ban"}
                    </button>
                    <button type="button" className={btnSm} onClick={() => setResetting(resetting === user.username ? undefined : user.username)}>
                      <KeyRound size={11} />
                      Reset password
                    </button>
                    <button type="button" className={btnSmDanger} onClick={() => confirmDelete(user.username)} disabled={deleteUser.isPending}>
                      <Trash2 size={11} />
                      Delete
                    </button>
                  </div>
                )}
                {resetting === user.username && (
                  <form
                    className="mt-1.5 flex gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      resetPassword.mutate({ username: user.username, password: newPassword });
                    }}
                  >
                    <input
                      type="password"
                      className={input}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New password (8+ characters)"
                      minLength={8}
                      required
                    />
                    <button type="submit" className={btnPrimary} disabled={resetPassword.isPending}>
                      Set
                    </button>
                  </form>
                )}
              </div>
            ))}
          </Box>
        ) : (
          <EmptyState
            title="No users yet"
            description="Create a user to get started"
            action={
              <button type="button" className={btnSm} onClick={() => setShowNewForm(true)}>
                Create user
              </button>
            }
          />
        )}
      </div>
    </>
  );
}
