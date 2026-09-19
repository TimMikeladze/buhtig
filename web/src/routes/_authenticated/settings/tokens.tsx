import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Token, NewToken } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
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
      <div className="max-w-2xl mx-auto p-3.5">
        {newToken && (
          <div className="mb-4 bg-[var(--acb)] border border-[var(--bd)] rounded p-3">
            <p className="text-xs text-[var(--tx)] font-semibold mb-2">Token created successfully</p>
            <p className="text-xs text-[var(--mu)] mb-3">Save this token now. You won't be able to see it again.</p>
            <div className="flex items-center gap-2 bg-[var(--bg)] border border-[var(--bd)] rounded p-2 mb-3">
              <code ref={tokenRef} className="flex-1 text-xs font-mono text-[var(--tx)] break-all">{newToken}</code>
              <button
                onClick={handleCopyToken}
                className="flex-shrink-0 p-1 text-[var(--mu)] hover:text-[var(--tx)] transition-colors"
                title="Copy token"
              >
                <Copy size={13} />
              </button>
            </div>
            {copiedState === "copied" && (
              <p className="text-xs text-[var(--ok)] mb-2">Copied to clipboard</p>
            )}
            {copiedState === "failed" && (
              <p className="text-xs text-[var(--wn)] mb-2">Couldn't copy automatically. The token is selected: press Ctrl/Cmd+C.</p>
            )}
            <button
              onClick={handleDismissToken}
              className="px-2 py-1 text-xs font-semibold border border-[var(--bd)] text-[var(--tx)] rounded hover:bg-[var(--hd)] transition-colors"
            >
              Dismiss
            </button>
          </div>
        )}

        {showNewForm ? (
          <div className="mb-6 border border-[var(--bd)] rounded p-3 bg-[var(--pn)]">
            <form onSubmit={handleCreateToken} className="space-y-3">
              <div>
                <label htmlFor="token-name" className="block text-xs font-semibold text-[var(--tx)] mb-1">
                  Token name
                </label>
                <input
                  id="token-name"
                  type="text"
                  value={tokenName}
                  onChange={(e) => setTokenName(e.target.value)}
                  placeholder="e.g., CI/CD"
                  disabled={createMutation.isPending}
                  className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
                  required
                  autoFocus
                />
              </div>

              {createMutation.isError && (
                <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
                  {getCreateErrorMessage()}
                </div>
              )}

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={createMutation.isPending || !tokenName.trim()}
                  className="px-3 py-1 text-xs font-semibold bg-[var(--ac)] text-[var(--bg)] rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
                >
                  {createMutation.isPending ? "Creating..." : "Create token"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewForm(false)}
                  disabled={createMutation.isPending}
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
              New token
            </button>
          </div>
        )}

        {deleteMutation.isError && (
          <div className="mb-4 text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
            {getRevokeErrorMessage()}
          </div>
        )}

        {tokensError ? (
          <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded">
            Failed to load tokens
          </div>
        ) : tokens && tokens.length > 0 ? (
          <div className="border border-[var(--bd)] rounded-sm overflow-hidden">
            {tokens.map((token, index) => (
              <div
                key={token.id}
                className={`flex items-center justify-between px-3 py-2 text-xs ${index !== tokens.length - 1 ? "border-b border-[var(--bd)]" : ""} ${token.revoked_at ? "opacity-60" : "hover:bg-[var(--hd)]"}`}
              >
                <div className="flex-1">
                  <div className="text-[var(--tx)] font-semibold">{token.name}</div>
                  <div className="text-[var(--mu)] text-xs mt-1">
                    Created <RelativeTime date={token.created_at} />
                    {token.last_used_at && (
                      <>
                        {" • "}
                        Last used <RelativeTime date={token.last_used_at} />
                      </>
                    )}
                    {token.revoked_at && (
                      <>
                        {" • "}
                        <span className="text-[var(--er)]">Revoked</span>
                      </>
                    )}
                  </div>
                </div>
                {!token.revoked_at && (
                  <button
                    onClick={() => handleRevokeToken(token.id)}
                    disabled={revokeInProgress === token.id}
                    className="ml-2 p-1 text-[var(--mu)] hover:text-[var(--er)] disabled:opacity-50 transition-colors"
                    title="Revoke token"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No tokens yet"
            description="Create a personal access token to use the API"
            action={
              <button
                onClick={() => setShowNewForm(true)}
                className="text-xs text-[var(--ac)] hover:underline font-semibold"
              >
                Create token
              </button>
            }
          />
        )}
      </div>
    </>
  );
}
