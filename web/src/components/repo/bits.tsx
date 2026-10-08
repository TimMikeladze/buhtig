import type { ReactNode } from "react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { commitHref, shortSha } from "@/lib/repo-paths";
import { cn } from "@/lib/utils";

/** Design system box: 1px border, panel background, 4px radius. */
export function Box({ className, children, id }: { className?: string; children: ReactNode; id?: string }) {
  return <div id={id} className={cn("mb-4 overflow-hidden rounded-lg border border-[var(--bd)] bg-[var(--pn)]", className)}>{children}</div>;
}

/** Box header strip: subtle background, muted text, actions pushed right with `ml-auto`. */
export function BoxHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex min-h-10 items-center gap-2 overflow-hidden whitespace-nowrap border-b border-[var(--bd)] bg-[var(--hd)] px-3 py-1.5 text-[var(--mu)] last:border-b-0", className)}>
      {children}
    </div>
  );
}

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full border border-[var(--bd2)] px-2 text-[11px] font-medium leading-[18px] text-[var(--mu)]", className)}>{children}</span>;
}

/** 7px status dot: ok, warn, error or merged. */
export function Dot({ tone = "ok", className }: { tone?: "ok" | "warn" | "error" | "merged"; className?: string }) {
  const color = { ok: "bg-[var(--ok)]", warn: "bg-[var(--wn)]", error: "bg-[var(--er)]", merged: "bg-[var(--merged)]" }[tone];
  return <span className={cn("inline-block size-[7px] shrink-0 rounded-full", color, className)} />;
}

/** A commit hash in the accent color, linking to the commit. */
export function Sha({ owner, repo, sha, className }: { owner: string; repo: string; sha: string; className?: string }) {
  return (
    <AppLink href={commitHref(owner, repo, sha)} className={cn("mono text-[12px] text-[var(--ac)] hover:underline", className)}>
      {shortSha(sha)}
    </AppLink>
  );
}

export function Author({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-[var(--mu)]", className)}>
      <Avatar username={name} size={16} />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** Small muted link-button used in box headers (raw, history, ...). */
export const headerLink = "text-[var(--mu)] hover:text-[var(--tx)]";
