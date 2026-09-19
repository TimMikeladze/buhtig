import type { ReactNode } from "react";
import { AppLink } from "@/components/app-link";
import { Avatar } from "@/components/avatar";
import { commitHref, shortSha } from "@/lib/repo-paths";
import { cn } from "@/lib/utils";

/** Design system box: 1px border, panel background, 4px radius. */
export function Box({ className, children, id }: { className?: string; children: ReactNode; id?: string }) {
  return <div id={id} className={cn("mb-3 overflow-hidden rounded border border-[var(--bd)] bg-[var(--pn)]", className)}>{children}</div>;
}

/** Box header strip: subtle background, muted text, actions pushed right with `ml-auto`. */
export function BoxHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex items-center gap-2 overflow-hidden whitespace-nowrap border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 py-1 text-[var(--mu)] last:border-b-0", className)}>
      {children}
    </div>
  );
}

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("rounded-[9px] border border-[var(--bd)] px-[7px] text-[10px] leading-[16px] text-[var(--mu)]", className)}>{children}</span>;
}

/** 7px status dot: ok, warn, error or merged. */
export function Dot({ tone = "ok", className }: { tone?: "ok" | "warn" | "error" | "merged"; className?: string }) {
  const color = { ok: "bg-[var(--ok)]", warn: "bg-[var(--wn)]", error: "bg-[var(--er)]", merged: "bg-[#8a5cf6]" }[tone];
  return <span className={cn("inline-block size-[7px] shrink-0 rounded-full", color, className)} />;
}

/** A commit hash in the accent color, linking to the commit. */
export function Sha({ owner, repo, sha, className }: { owner: string; repo: string; sha: string; className?: string }) {
  return (
    <AppLink href={commitHref(owner, repo, sha)} className={cn("text-[var(--ac)] hover:underline", className)}>
      {shortSha(sha)}
    </AppLink>
  );
}

export function Author({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-[5px] text-[var(--mu)]", className)}>
      <Avatar username={name} className="size-[14px] shrink-0 text-[9px]" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** Small muted link-button used in box headers (raw, history, ...). */
export const headerLink = "text-[var(--mu)] hover:text-[var(--tx)]";
