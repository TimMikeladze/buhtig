import { Link } from "@tanstack/react-router";
import { ArrowLeft, Compass } from "lucide-react";
import { btn, btnPrimary } from "@/components/controls";

/** 404 body: unknown paths, and screens the caller may not see (the server decides, we don't reveal). */
export function NotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center bg-[var(--bg)] px-6 py-16">
      <div className="flex max-w-sm flex-col items-center text-center">
        <span className="mb-5 inline-flex size-14 items-center justify-center rounded-2xl border border-[var(--bd)] bg-[var(--pn)] text-[var(--ac)] shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
          <Compass size={26} strokeWidth={1.75} />
        </span>
        <p className="mono text-xs font-medium text-[var(--ac)]">404</p>
        <h1 className="mt-1 text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">This page isn't here</h1>
        <p className="mt-2 text-balance text-[13px] text-[var(--mu)]">It may have moved, been deleted, or you may not have access to it.</p>
        <div className="mt-6 flex gap-2">
          <button type="button" className={btn} onClick={() => window.history.back()}>
            <ArrowLeft /> Go back
          </button>
          <Link to="/" className={btnPrimary}>
            Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
