import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { btn, btnPrimary } from "@/components/controls";
import { GithubMark } from "@/components/github-mark";
import { cn } from "@/lib/utils";
import { api, safeNext } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { fetchSession, SESSION_KEY } from "@/lib/session";

interface LoginSearchParams {
  next?: string;
  /** The OAuth callback redirects back here with a reason when a GitHub sign-in is refused. */
  error?: string;
}

interface AuthProviders {
  password: boolean;
  github: boolean;
}

/** The callback's codes, plus Better Auth's own, in words a person can act on. */
const OAUTH_ERRORS: Record<string, string> = {
  signup_disabled: "That GitHub account has no buhtig user, and sign-up is disabled. Ask an admin to create one.",
  login_not_allowed: "That GitHub account is not on this server's allowlist.",
  account_not_linked: "That GitHub account is not linked to a buhtig user with the same verified email.",
  email_not_verified: "Verify your primary email address on GitHub, then try again.",
};

export const Route = createFileRoute("/login")({
  validateSearch: (search): LoginSearchParams => ({
    next: typeof search.next === "string" ? search.next : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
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

  // Whether to draw the GitHub button at all: the server decides, we only ask.
  const { data: providers } = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: () => api.get<AuthProviders>("/auth/providers"),
    staleTime: Infinity,
    retry: false,
  });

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

  const oauthError = search.error ? (OAUTH_ERRORS[search.error] ?? "GitHub sign-in failed. Please try again.") : undefined;

  const isLoading = loginMutation.isPending;
  const showThrottleMessage = errorCode === "too_many_requests";

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-[var(--bg)] px-4 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_at_top,color-mix(in_srgb,var(--ac)_14%,transparent),transparent_70%)]" />
      <div className="relative w-full max-w-[380px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <BrandMark />
          <h1 className="mt-4 text-2xl font-semibold tracking-[-0.02em] text-[var(--tx)]">Sign in to buhtig</h1>
          <p className="mt-1 text-[13px] text-[var(--mu)]">Your self-hosted git forge</p>
        </div>

        <div className="rounded-xl border border-[var(--bd)] bg-[var(--pn)] p-6 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_28px_rgb(0_0_0/0.06)]">
          {providers?.github && (
            <>
              <button
                type="button"
                disabled={isLoading}
                onClick={() =>
                  authClient.signIn.social({
                    provider: "github",
                    callbackURL: safeNext(search.next, "/"),
                    // A refusal comes back to this page as ?error=<code>.
                    errorCallbackURL: "/login",
                  })
                }
                className={cn(btn, "h-9 w-full text-[14px]")}
              >
                <GithubMark />
                Continue with GitHub
              </button>
              <div className="my-5 flex items-center gap-3 text-xs text-[var(--mu)]">
                <span className="h-px flex-1 bg-[var(--bd)]" />
                or with your password
                <span className="h-px flex-1 bg-[var(--bd)]" />
              </div>
            </>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="username" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                Username
              </label>
              <input
                id="username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoFocus
                disabled={isLoading}
                className="h-9 w-full rounded-md border border-[var(--bd2)] bg-[var(--pn)] px-3 text-[14px] text-[var(--tx)] outline-none transition-colors placeholder:text-[var(--mu)] focus:border-[var(--ac)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--ac)_22%,transparent)] disabled:opacity-60"
                required
              />
            </div>

            <div>
              <label htmlFor="password" className="mb-1.5 block text-[13px] font-semibold text-[var(--tx)]">
                Password
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                disabled={isLoading}
                className="h-9 w-full rounded-md border border-[var(--bd2)] bg-[var(--pn)] px-3 text-[14px] text-[var(--tx)] outline-none transition-colors placeholder:text-[var(--mu)] focus:border-[var(--ac)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--ac)_22%,transparent)] disabled:opacity-60"
                required
              />
            </div>

            {oauthError && !errorCode && (
              <div className="flex items-start gap-2 rounded-md border px-3 py-2 text-[13px] border-[color-mix(in_srgb,var(--er)_40%,var(--bd))] bg-[color-mix(in_srgb,var(--er)_8%,transparent)] text-[var(--er)]" role="alert">
                <CircleAlert size={15} className="mt-0.5 shrink-0" />
                {oauthError}
              </div>
            )}

            {showThrottleMessage && (
              <div className="flex items-start gap-2 rounded-md border px-3 py-2 text-[13px] border-[color-mix(in_srgb,var(--wn)_40%,var(--bd))] bg-[color-mix(in_srgb,var(--wn)_10%,transparent)] text-[var(--tx)]" role="alert">
                <CircleAlert size={15} className="mt-0.5 shrink-0 text-[var(--wn)]" />
                Too many login attempts. Please try again later.
              </div>
            )}

            {errorCode && !showThrottleMessage && (
              <div className="flex items-start gap-2 rounded-md border px-3 py-2 text-[13px] border-[color-mix(in_srgb,var(--er)_40%,var(--bd))] bg-[color-mix(in_srgb,var(--er)_8%,transparent)] text-[var(--er)]" role="alert">
                <CircleAlert size={15} className="mt-0.5 shrink-0" />
                {errorMessage || "Invalid username or password"}
              </div>
            )}

            <button type="submit" disabled={isLoading} className={cn(btnPrimary, "h-9 w-full text-[14px]")}>
              {isLoading ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </div>
        <p className="mt-6 text-center text-xs text-[var(--mu)]">Accounts are created by an administrator.</p>
      </div>
    </div>
  );
}

/** The bun mark, large. */
function BrandMark() {
  return (
    <span className="inline-flex size-14 items-center justify-center rounded-2xl border border-[var(--bd)] bg-[var(--pn)] shadow-[0_1px_2px_rgb(0_0_0/0.05)]">
      <svg width="36" height="36" viewBox="0 0 16 16" aria-hidden="true">
        <ellipse cx="8" cy="9.4" rx="6.6" ry="5.1" fill="var(--ac)" />
        <path d="M3.4 7.2c1.4-1 3-1.5 4.6-1.5s3.2.5 4.6 1.5" stroke="var(--bg)" strokeOpacity=".35" strokeWidth=".7" fill="none" strokeLinecap="round" />
        <circle cx="5.8" cy="9.8" r=".9" fill="var(--bg)" />
        <circle cx="10.2" cy="9.8" r=".9" fill="var(--bg)" />
      </svg>
    </span>
  );
}
