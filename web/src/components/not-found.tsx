import { Link } from "@tanstack/react-router";

/** 404 body: unknown paths, and screens the caller may not see (the server decides, we don't reveal). */
export function NotFound() {
  return (
    <div className="flex min-h-64 items-center justify-center bg-[var(--bg)] p-6">
      <div className="text-center">
        <h1 className="mb-2 text-lg font-semibold text-[var(--tx)]">404 Not Found</h1>
        <p className="mb-6 text-xs text-[var(--mu)]">The page you're looking for doesn't exist.</p>
        <Link to="/" className="text-xs font-semibold text-[var(--lk)]">
          Back to home
        </Link>
      </div>
    </div>
  );
}
