import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { btnPrimary } from "@/components/controls";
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
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-6">
      <div className="flex max-w-md flex-col items-center text-center">
        <span className="mb-5 inline-flex size-14 items-center justify-center rounded-2xl border border-[var(--bd)] bg-[var(--pn)] text-[var(--er)]">
          <TriangleAlert size={26} strokeWidth={1.75} />
        </span>
        <h1 className="text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">Something went wrong</h1>
        <p className="mt-2 text-balance text-[13px] text-[var(--mu)]">{error instanceof Error ? error.message : "An unexpected error stopped this page from loading."}</p>
        <button type="button" className={`${btnPrimary} mt-6`} onClick={() => window.location.reload()}>
          Reload
        </button>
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
