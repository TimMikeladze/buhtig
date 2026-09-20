import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { GithubMark } from "@/components/github-mark";
import { PageHeader } from "@/components/page-header";
import { btn, btnPrimary, btnSmDanger, input } from "@/components/controls";
import { Box, BoxHeader } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { api } from "@/lib/api";
import { authClient, unwrap, type AccountRow, type SessionRow } from "@/lib/auth-client";

export const Route = createFileRoute("/_authenticated/settings/account")({
  component: AccountPage,
});

const SESSIONS_KEY = ["auth", "sessions"] as const;
const ACCOUNTS_KEY = ["auth", "accounts"] as const;

/** Change your password, connect GitHub, and see where you are signed in. All three are Better Auth's. */
function AccountPage() {
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);

  const sessions = useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: async (): Promise<SessionRow[]> => unwrap(await authClient.listSessions()),
  });

  const providers = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: () => api.get<{ github: boolean }>("/auth/providers"),
    staleTime: Infinity,
  });

  const accounts = useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: async (): Promise<AccountRow[]> => unwrap(await authClient.listAccounts()),
  });

  const unlink = useMutation({
    mutationFn: async (account: AccountRow) => {
      unwrap(await authClient.unlinkAccount({ accountId: account.id }));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
  });

  const github = (accounts.data ?? []).find((a) => a.providerId === "github");

  const changePassword = useMutation({
    mutationFn: async (v: { current: string; next: string }) => {
      // Changing a password is also how you get rid of a session you do not trust.
      unwrap(await authClient.changePassword({ currentPassword: v.current, newPassword: v.next, revokeOtherSessions: true }));
    },
    onSuccess: async () => {
      setCurrent("");
      setNext("");
      setDone(true);
      await qc.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
  });

  const revokeOthers = useMutation({
    mutationFn: async () => {
      unwrap(await authClient.revokeOtherSessions());
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: SESSIONS_KEY }),
  });

  const revokeOne = useMutation({
    mutationFn: async (token: string) => {
      unwrap(await authClient.revokeSession({ token }));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: SESSIONS_KEY }),
  });

  const rows = sessions.data ?? [];

  return (
    <>
      <PageHeader title="Account" description="Your password, connected accounts and signed-in sessions" />
      <div className="mx-auto max-w-3xl p-3.5 text-xs">
        <Box>
          <BoxHeader>Change password</BoxHeader>
          <form
            className="space-y-2 p-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              setDone(false);
              changePassword.mutate({ current, next });
            }}
          >
            <div>
              <label htmlFor="current" className="mb-1 block font-semibold text-[var(--tx)]">
                Current password
              </label>
              <input id="current" type="password" className={input} value={current} onChange={(e) => setCurrent(e.target.value)} required />
            </div>
            <div>
              <label htmlFor="next" className="mb-1 block font-semibold text-[var(--tx)]">
                New password
              </label>
              <input id="next" type="password" className={input} value={next} onChange={(e) => setNext(e.target.value)} minLength={8} required />
              <p className="mt-1 text-[var(--mu)]">At least 8 characters. Your other sessions are signed out.</p>
            </div>
            {changePassword.isError && (
              <p role="alert" className="text-[var(--er)]">
                {(changePassword.error as Error).message}
              </p>
            )}
            {done && <p className="text-[var(--ok)]">Password changed.</p>}
            <button type="submit" className={btnPrimary} disabled={changePassword.isPending || !current || !next}>
              {changePassword.isPending ? "Saving…" : "Change password"}
            </button>
          </form>
        </Box>

        {providers.data?.github && (
          <Box>
            <BoxHeader>Connected accounts</BoxHeader>
            <div className="flex items-center gap-2 p-2.5">
              <GithubMark />
              <div className="min-w-0 flex-1">
                <div className="text-[var(--tx)]">GitHub</div>
                <div className="text-[var(--mu)]">
                  {github ? "Connected — you can sign in with GitHub." : "Not connected. Your GitHub email must match this account's email."}
                </div>
              </div>
              {github ? (
                <button type="button" className={btnSmDanger} onClick={() => unlink.mutate(github)} disabled={unlink.isPending}>
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  className={btn}
                  onClick={() => authClient.linkSocial({ provider: "github", callbackURL: "/settings/account" })}
                >
                  Connect
                </button>
              )}
            </div>
            {unlink.isError && (
              // Better Auth refuses to remove the last way into an account.
              <p role="alert" className="px-2.5 pb-2.5 text-[var(--er)]">
                {(unlink.error as Error).message}
              </p>
            )}
          </Box>
        )}

        <Box>
          <BoxHeader>
            Sessions
            <button
              type="button"
              className={`${btn} ml-auto`}
              onClick={() => revokeOthers.mutate()}
              disabled={revokeOthers.isPending || rows.length < 2}
            >
              <LogOut size={12} />
              Sign out other sessions
            </button>
          </BoxHeader>
          {sessions.isError ? (
            <p className="p-2.5 text-[var(--er)]">Failed to load sessions</p>
          ) : rows.length === 0 ? (
            <p className="p-2.5 text-[var(--mu)]">No sessions.</p>
          ) : (
            rows.map((s) => (
              <div key={s.id} className="flex items-center gap-2 border-b border-[var(--bd)] px-2.5 py-2 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[var(--tx)]">{s.userAgent || "Unknown browser"}</div>
                  <div className="text-[var(--mu)]">
                    {s.ipAddress ? `${s.ipAddress} · ` : ""}started <RelativeTime date={s.createdAt} /> · expires{" "}
                    {/* RelativeTime only reads backwards; an expiry is in the future, so show the date. */}
                    <time dateTime={new Date(s.expiresAt).toISOString()}>{new Date(s.expiresAt).toLocaleDateString()}</time>
                  </div>
                </div>
                <button type="button" className={btnSmDanger} onClick={() => revokeOne.mutate(s.token)} disabled={revokeOne.isPending}>
                  Revoke
                </button>
              </div>
            ))
          )}
        </Box>
      </div>
    </>
  );
}
