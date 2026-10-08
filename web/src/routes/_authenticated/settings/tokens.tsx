import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Token, NewToken } from "@/lib/types";
import { btn, btnPrimary, btnSm, btnSmDanger, input } from "@/components/controls";
import { EmptyState } from "@/components/empty-state";
import { SettingsSectionCard } from "@/components/settings/settings-layout";
import { UserSettingsLayout } from "@/components/settings/user-settings-layout";
import { RelativeTime } from "@/components/relative-time";
import { CircleCheck, Copy, KeyRound, Plus, Trash2 } from "lucide-react";

export const Route = createFileRoute("/_authenticated/settings/tokens")({
  component: TokensPage,
});

function TokensPage() {
  const { user } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [showNewForm, setShowNewForm] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [newToken, setNewToken] = useState<string>();
  const [copiedState, setCopiedState] = useState<"copied" | "failed" | undefined>();
  const tokenRef = useRef<HTMLElement>(null);
  const [revokeInProgress, setRevokeInProgress] = useState<number>();

  const { data: tokens, isError: tokensError } = useQuery({
    queryKey: ["tokens"],
    queryFn: () => api.get<Token[]>("/user/tokens"),
  });

  const createMutation = useMutation({
    mutationFn: (name: string) =>
      api.post<NewToken>("/user/tokens", { name }),
    onSuccess: (data) => {
      setNewToken(data.token);
      setTokenName("");
      queryClient.invalidateQueries({ queryKey: ["tokens"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/user/tokens/${id}`),
    onSuccess: () => {
      setRevokeInProgress(undefined);
      queryClient.invalidateQueries({ queryKey: ["tokens"] });
    },
    onError: () => {
      setRevokeInProgress(undefined);
    },
  });

  const handleCreateToken = (e: React.FormEvent) => {
    e.preventDefault();
    if (tokenName.trim()) {
      createMutation.mutate(tokenName);
    }
  };

  const handleCopyToken = () => {
    if (!newToken) return;
    if (!navigator.clipboard) {
      selectToken();
      setCopiedState("failed");
      return;
    }
    navigator.clipboard.writeText(newToken).then(
      () => {
        setCopiedState("copied");
        setTimeout(() => setCopiedState(undefined), 2000);
      },
      () => {
        selectToken();
        setCopiedState("failed");
      },
    );
  };

  /** No clipboard access (insecure origin, denied): select the token so Ctrl/Cmd+C works. */
  const selectToken = () => {
    const el = tokenRef.current;
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  const handleDismissToken = () => {
    setNewToken(undefined);
  };

  const handleRevokeToken = (id: number) => {
    if (confirm("Are you sure you want to revoke this token?")) {
      setRevokeInProgress(id);
      deleteMutation.mutate(id);
    }
  };

  const getCreateErrorMessage = () => {
    if (createMutation.error instanceof ApiError) {
      return createMutation.error.message;
    }
    return "Failed to create token";
  };

  const getRevokeErrorMessage = () => {
    if (deleteMutation.error instanceof ApiError) {
      return deleteMutation.error.message;
    }
    return "Failed to revoke token";
  };

  return (
    <>
      <UserSettingsLayout username={user.username} active="tokens">
        {newToken && (
          <div className="mb-6 overflow-hidden rounded-lg border border-[color-mix(in_srgb,var(--ok)_45%,var(--bd))] bg-[color-mix(in_srgb,var(--ok)_7%,var(--pn))]">
            <div className="flex items-start gap-3 px-5 py-4">
              <CircleCheck size={18} className="mt-0.5 shrink-0 text-[var(--ok)]" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-[var(--tx)]">Token created</p>
                <p className="text-[13px] text-[var(--mu)]">Copy it now. It won't be shown again.</p>
              </div>
              <button type="button" onClick={handleDismissToken} className={btnSm}>
                Dismiss
              </button>
            </div>
            <div className="flex items-center gap-2 px-5 pb-4">
              <code ref={tokenRef} className="min-w-0 flex-1 break-all rounded-md border border-[var(--bd)] bg-[var(--pn)] px-3 py-1.5 text-[13px] text-[var(--tx)]">{newToken}</code>
              <button type="button" onClick={handleCopyToken} className={btn} title="Copy token">
                <Copy />
                {copiedState === "copied" ? "Copied" : "Copy"}
              </button>
            </div>
            {copiedState === "failed" && (
              <p className="px-5 pb-4 text-xs text-[var(--wn)]">Couldn't copy automatically. The token is selected: press Ctrl/Cmd+C.</p>
            )}
          </div>
        )}

        {showNewForm && (
          <SettingsSectionCard title="New token" description="Use it as a Bearer token for the API, or as the password for git over HTTP.">
            <form onSubmit={handleCreateToken} className="flex flex-col gap-4 p-5">
              <div className="max-w-[320px]">
                <label htmlFor="token-name" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                  Token name
                </label>
                <input
                  id="token-name"
                  type="text"
                  value={tokenName}
                  onChange={(e) => setTokenName(e.target.value)}
                  placeholder="e.g., CI/CD"
                  disabled={createMutation.isPending}
                  className={input}
                  required
                  autoFocus
                />
              </div>
              {createMutation.isError && (
                <p className="text-xs text-[var(--er)]" role="alert">
                  {getCreateErrorMessage()}
                </p>
              )}
              <div className="flex gap-2">
                <button type="button" onClick={() => setShowNewForm(false)} disabled={createMutation.isPending} className={btn}>
                  Cancel
                </button>
                <button type="submit" disabled={createMutation.isPending || !tokenName.trim()} className={btnPrimary}>
                  {createMutation.isPending ? "Creating..." : "Create token"}
                </button>
              </div>
            </form>
          </SettingsSectionCard>
        )}

        {deleteMutation.isError && (
          <p className="mb-3 text-xs text-[var(--er)]" role="alert">
            {getRevokeErrorMessage()}
          </p>
        )}

        <SettingsSectionCard
          title="Personal access tokens"
          description="Tokens act as you over the API and git. Revoke any you no longer use."
          actions={
            !showNewForm && (
              <button type="button" onClick={() => setShowNewForm(true)} className={btnPrimary}>
                <Plus /> New token
              </button>
            )
          }
        >
          {tokensError ? (
            <p className="px-4 py-3 text-[var(--er)]">Failed to load tokens</p>
          ) : !tokens ? (
            <p className="px-4 py-3 text-[var(--mu)]">Loading…</p>
          ) : tokens.length === 0 ? (
            <EmptyState icon={KeyRound} title="No tokens yet" description="Create a personal access token to use the API or push over HTTP." />
          ) : (
            tokens.map((token) => (
              <div
                key={token.id}
                className={`flex items-center justify-between gap-3 border-b border-[var(--bd)] px-5 py-3 last:border-b-0 ${token.revoked_at ? "opacity-60" : ""}`}
              >
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--hv)] text-[var(--mu)]">
                  <KeyRound size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-[var(--tx)]">{token.name}</span>
                  <span className="block text-xs text-[var(--mu)]">
                    Created <RelativeTime date={token.created_at} />
                    {token.last_used_at && (
                      <>
                        {" · "}
                        Last used <RelativeTime date={token.last_used_at} />
                      </>
                    )}
                    {token.revoked_at && (
                      <>
                        {" · "}
                        <span className="text-[var(--er)]">Revoked</span>
                      </>
                    )}
                  </span>
                </div>
                {!token.revoked_at && (
                  <button
                    type="button"
                    onClick={() => handleRevokeToken(token.id)}
                    disabled={revokeInProgress === token.id}
                    className={btnSmDanger}
                    title="Revoke token"
                    aria-label={`Revoke ${token.name}`}
                  >
                    <Trash2 /> Revoke
                  </button>
                )}
              </div>
            ))
          )}
        </SettingsSectionCard>
      </UserSettingsLayout>
    </>
  );
}
