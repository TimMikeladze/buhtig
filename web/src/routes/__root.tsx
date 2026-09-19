import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet, rootRouteWithContext } from "@tanstack/react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useUnauthorizedRedirect } from "@/lib/use-unauthorized-redirect";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Root,
  notFoundComponent: NotFound,
});

function Root() {
  useUnauthorizedRedirect();
  return (
    <TooltipProvider>
      <Outlet />
      <Toaster />
    </TooltipProvider>
  );
}

function NotFound() {
  return (
    <div className="flex items-center justify-center min-h-screen bg-[var(--bg)]">
      <div className="text-center">
        <h1 className="text-2xl font-semibold text-[var(--tx)] mb-2">404 Not Found</h1>
        <p className="text-sm text-[var(--mu)] mb-6">The page you're looking for doesn't exist.</p>
        <Link to="/" className="text-xs text-[var(--ac)] hover:underline font-semibold">
          Back to home
        </Link>
      </div>
    </div>
  );
}
