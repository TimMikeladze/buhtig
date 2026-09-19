import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { api, ApiError, loginUrl } from "@/lib/api";
import type { User } from "@/lib/types";
import { AppShell } from "@/components/app-shell";

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async ({ context, location }) => {
    try {
      const user = await context.queryClient.fetchQuery({
        queryKey: ["session"],
        queryFn: () => api.get<User>("/session"),
      });
      if (!user) {
        throw redirect({
          to: "/login",
          search: { next: location.pathname + (location.searchStr || "") + (location.hash || "") },
        });
      }
      return { user };
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthorized) {
        throw redirect({
          to: "/login",
          search: { next: location.pathname + (location.searchStr || "") + (location.hash || "") },
        });
      }
      throw error;
    }
  },
  component: AuthenticatedLayout,
  errorComponent: ({ error }) => (
    <div className="flex items-center justify-center min-h-screen bg-[var(--bg)]">
      <div className="text-center">
        <h1 className="text-lg font-semibold text-[var(--tx)] mb-2">Error</h1>
        <p className="text-sm text-[var(--mu)] mb-4">
          {error instanceof Error ? error.message : "Something went wrong"}
        </p>
      </div>
    </div>
  ),
});

function AuthenticatedLayout() {
  const { user } = Route.useRouteContext();

  return (
    <AppShell user={user}>
      <Outlet />
    </AppShell>
  );
}
