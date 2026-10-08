import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Content column shared by every page: centred, 1280px max, 16px gutter (24px from md). */
export const container = "mx-auto w-full max-w-[1280px] px-4 md:px-6";

/** The row under the repo header: switcher, breadcrumb, clone box, page actions. */
export function RepoBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(container, "flex flex-wrap items-center gap-2 pt-4 pb-3", className)}>{children}</div>;
}

/** Page body inside the content column. */
export function RepoBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(container, "pb-10", className)}>{children}</div>;
}
