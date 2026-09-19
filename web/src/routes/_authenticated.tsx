import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { ApiError } from "@/lib/api";
import { ensureSession } from "@/lib/session";
import { AppShell } from "@/components/app-shell";

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async ({ context, location }) => {
    try {
      const user = await ensureSession(context.queryClient);
      if (!user) {
        throw redirect({
          to: "/login",
          search: { next: location.href },
        });
      }
      return { user };
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthorized) {
        throw redirect({
          to: "/login",
          search: { next: location.href },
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
