import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The row under the repo header: switcher, breadcrumb, clone box. */
export function RepoBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-wrap items-center gap-2 px-2.5 py-2 md:px-3.5", className)}>{children}</div>;
}

/** Page body padding matching the bar. */
export function RepoBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("px-2.5 pb-3.5 md:px-3.5", className)}>{children}</div>;
}
