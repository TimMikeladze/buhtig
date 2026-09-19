import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Token, NewToken } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { btn, btnPrimary, btnSm, btnSmPrimary, input } from "@/components/controls";
import { Box, BoxHeader, Pill } from "@/components/repo/bits";
import { RelativeTime } from "@/components/relative-time";
import { Copy, Trash2 } from "lucide-react";

export const Route = createFileRoute("/_authenticated/settings/tokens")({
  component: TokensPage,
});

function TokensPage() {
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
      <PageHeader
        title="Personal access tokens"
        description="Create and manage your personal access tokens for API authentication"
      />
      <div className="p-2.5 md:p-3.5">
        {newToken && (
          <Box className="border-[var(--ac)]">
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">Token created</b>
              <span className="truncate">Save it now: it won't be shown again.</span>
              <button type="button" onClick={handleDismissToken} className={`${btnSm} ml-auto`}>
                Dismiss
              </button>
            </BoxHeader>
            <div className="flex items-center gap-2 p-2.5">
              <code ref={tokenRef} className="min-w-0 flex-1 break-all rounded-[2px] bg-[var(--hd)] px-1.5 py-0.5 text-xs text-[var(--tx)]">{newToken}</code>
              <button type="button" onClick={handleCopyToken} className={btn} title="Copy token">
                <Copy size={13} strokeWidth={1.5} />
                copy
              </button>
            </div>
            {copiedState === "copied" && <p className="px-2.5 pb-2 text-xs text-[var(--ok)]">Copied to clipboard</p>}
            {copiedState === "failed" && (
              <p className="px-2.5 pb-2 text-xs text-[var(--wn)]">Couldn't copy automatically. The token is selected: press Ctrl/Cmd+C.</p>
            )}
          </Box>
        )}

        {showNewForm && (
          <Box>
            <BoxHeader>
              <b className="font-semibold text-[var(--tx)]">New token</b>
            </BoxHeader>
            <form onSubmit={handleCreateToken} className="flex flex-col gap-2 p-2.5">
              <div className="max-w-[320px]">
                <label htmlFor="token-name" className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">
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
          </Box>
        )}

        {deleteMutation.isError && (
          <p className="mb-3 text-xs text-[var(--er)]" role="alert">
            {getRevokeErrorMessage()}
          </p>
        )}

        <Box>
          <BoxHeader>
            <b className="font-semibold text-[var(--tx)]">Tokens</b>
            {tokens && <Pill>{tokens.length}</Pill>}
            {!showNewForm && (
              <button type="button" onClick={() => setShowNewForm(true)} className={`${btnSmPrimary} ml-auto`}>
                New token
              </button>
            )}
          </BoxHeader>
          {tokensError ? (
            <p className="px-2.5 py-2 text-[var(--er)]">Failed to load tokens</p>
          ) : !tokens ? (
            <p className="px-2.5 py-2 text-[var(--mu)]">Loading…</p>
          ) : tokens.length === 0 ? (
            <p className="px-2.5 py-3 text-[var(--mu)]">No tokens yet. Create a personal access token to use the API.</p>
          ) : (
            tokens.map((token) => (
              <div
                key={token.id}
                className={`flex min-h-[24px] items-center justify-between gap-2 border-b border-[var(--bd)] px-2.5 py-[3px] last:border-b-0 ${token.revoked_at ? "opacity-60" : "hover:bg-[var(--hd)]"}`}
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                  <span className="truncate font-semibold text-[var(--tx)]">{token.name}</span>
                  <span className="text-[11px] text-[var(--mu)]">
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
                    className="shrink-0 text-[var(--mu)] hover:text-[var(--er)] disabled:opacity-50"
                    title="Revoke token"
                    aria-label={`Revoke ${token.name}`}
                  >
                    <Trash2 size={13} strokeWidth={1.5} />
                  </button>
                )}
              </div>
            ))
          )}
        </Box>
      </div>
    </>
  );
}
