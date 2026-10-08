import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { KeyRound, ShieldOff, ShieldCheck, Trash2, UserX, UserCheck, UserPlus } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { User } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { NotFound } from "@/components/not-found";
import { EmptyState } from "@/components/empty-state";
import { RelativeTime } from "@/components/relative-time";
import { btn, btnPrimary, btnSm, btnSmDanger, input } from "@/components/controls";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { Avatar } from "@/components/avatar";
import { SettingsSectionCard } from "@/components/settings/settings-layout";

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
      <PageHeader
        title="Users"
        description="Create users, grant and remove admin, ban, reset passwords"
        actions={
          !showNewForm && (
            <button type="button" className={btnPrimary} onClick={() => setShowNewForm(true)}>
              <UserPlus /> New user
            </button>
          )
        }
      />
      <div className="mx-auto w-full max-w-[1280px] px-4 py-6 md:px-6">
        {notice && <p className="mb-4 rounded-md border border-[var(--bd)] bg-[var(--pn)] px-4 py-2.5 text-[13px] text-[var(--mu)]">{notice}</p>}

        {showNewForm && (
          <SettingsSectionCard title="New user" description="They can sign in right away with this password.">
            <form
              className="grid gap-4 p-5 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                createUser.mutate({ username, email, password, is_admin: isAdmin });
              }}
            >
              <div>
                <label htmlFor="username" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                  Username
                </label>
                <input id="username" className={input} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="john" required />
              </div>
              <div>
                <label htmlFor="email" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                  Email
                </label>
                <input id="email" type="email" className={input} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="john@example.com" required />
              </div>
              <div>
                <label htmlFor="password" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                  Password
                </label>
                <input id="password" type="password" className={input} value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
              </div>
              <label className="flex items-center gap-2 self-end pb-1.5">
                <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} className="size-3.5 accent-[var(--ac)]" />
                <span className="text-[var(--tx)]">Administrator</span>
              </label>
              {createUser.isError && (
                <p role="alert" className="text-[var(--er)] sm:col-span-2">
                  {createUser.error instanceof ApiError ? createUser.error.message : "Failed to create user"}
                </p>
              )}
              <div className="flex justify-end gap-2 sm:col-span-2">
                <button type="button" className={btn} onClick={() => setShowNewForm(false)}>
                  Cancel
                </button>
                <button type="submit" className={btnPrimary} disabled={createUser.isPending}>
                  {createUser.isPending ? "Creating…" : "Create user"}
                </button>
              </div>
            </form>
          </SettingsSectionCard>
        )}

        {usersError ? (
          <p className="text-[var(--er)]">Failed to load users</p>
        ) : users && users.length > 0 ? (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">All users</b>
              <span className="rounded-full bg-[var(--hv)] px-1.5 text-[11px] font-medium leading-[18px]">{users.length}</span>
            </BoxHeader>
            {users.map((user) => (
              <div key={user.id} className="border-b border-[var(--bd)] px-4 py-3 last:border-b-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Avatar username={user.username} size={32} />
                  <div className="min-w-0 flex-1 basis-[180px]">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[var(--tx)]">{user.username}</span>
                      {user.id === me.id && <span className="text-xs text-[var(--mu)]">(you)</span>}
                      {user.is_admin && <Pill className="border-[var(--ac)] bg-[var(--acb)] text-[var(--ac)]">Admin</Pill>}
                      {user.banned && <Pill className="border-[var(--er)] text-[var(--er)]">Banned</Pill>}
                    </div>
                    <div className="truncate text-xs text-[var(--mu)]">
                      {user.email} · joined <RelativeTime date={user.created_at} />
                    </div>
                  </div>
                {user.id !== me.id && (
                  <div className="flex flex-wrap gap-1.5">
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
                </div>
                {resetting === user.username && (
                  <form
                    className="mt-3 ml-11 flex max-w-md gap-2"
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
        ) : users ? (
          <EmptyState
            title="No users yet"
            description="Create a user to get started"
            action={
              <button type="button" className={btnSm} onClick={() => setShowNewForm(true)}>
                Create user
              </button>
            }
          />
        ) : (
          <p className="text-[var(--mu)]">Loading…</p>
        )}
      </div>
    </>
  );
}
