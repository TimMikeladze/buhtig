import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { safeNext } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { fetchSession, SESSION_KEY } from "@/lib/session";

interface LoginSearchParams {
  next?: string;
}

export const Route = createFileRoute("/login")({
  validateSearch: (search): LoginSearchParams => ({
    next: typeof search.next === "string" ? search.next : undefined,
  }),
  component: LoginPage,
});

function LoginPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const search = useSearch({ from: "/login" });
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errorCode, setErrorCode] = useState<string>();
  const [errorMessage, setErrorMessage] = useState<string>();

  const { data: session } = useQuery({
    queryKey: SESSION_KEY,
    queryFn: fetchSession,
    staleTime: 0,
    retry: false,
  });

  // Already signed in (or just signed in): go where ?next= says.
  useEffect(() => {
    if (session) void navigate({ href: safeNext(search.next, "/"), replace: true });
  }, [session, search.next, navigate]);

  const loginMutation = useMutation({
    mutationFn: async (creds: { username: string; password: string }) => {
      const { error } = await authClient.signIn.username(creds);
      if (error) {
        const failure = new Error(error.message || "Invalid username or password") as Error & { status?: number };
        failure.status = error.status;
        throw failure;
      }
      // Ask the server who we are in buhtig's own shape (is_admin, username).
      return fetchSession();
    },
    onSuccess: (user) => {
      // The session query still holds "signed out"; updating it lets the effect above navigate.
      queryClient.setQueryData(SESSION_KEY, user);
    },
    onError: (error: Error & { status?: number }) => {
      // 429 is the sign-in rate limit; 403 is a banned account.
      setErrorCode(error.status === 429 ? "too_many_requests" : "unauthorized");
      setErrorMessage(error.status === 429 ? undefined : error.message);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorCode(undefined);
    setErrorMessage(undefined);
    loginMutation.mutate({ username, password });
  };

  const isLoading = loginMutation.isPending;
  const showThrottleMessage = errorCode === "too_many_requests";

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8">
          <h1 className="text-xl font-semibold text-[var(--tx)] mb-2">Sign in to buhtig</h1>
          <p className="text-xs text-[var(--mu)]">Enter your credentials to continue</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="username" className="block text-xs font-medium text-[var(--tx)] mb-1">
              Username
            </label>
            <input
              id="username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter your username"
              disabled={isLoading}
              className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
              required
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-xs font-medium text-[var(--tx)] mb-1">
              Password
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              disabled={isLoading}
              className="w-full px-3 py-2 text-xs border border-[var(--bd)] rounded bg-[var(--bg)] text-[var(--tx)] placeholder-[var(--mu)] focus:outline-none focus:ring-1 focus:ring-[var(--ac)]"
              required
            />
          </div>

          {showThrottleMessage && (
            <div className="text-xs text-[var(--wn)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
              Too many login attempts. Please try again later.
            </div>
          )}

          {errorCode && !showThrottleMessage && (
            <div className="text-xs text-[var(--er)] bg-[var(--pn)] border border-[var(--bd)] px-3 py-2 rounded" role="alert">
              {errorMessage || "Invalid username or password"}
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full px-3 py-2 text-xs font-semibold bg-[var(--ac)] text-[var(--bg)] rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {isLoading ? "Signing in..." : "Sign in"}
          </button>
        </form>
      </div>
    </div>
  );
}
