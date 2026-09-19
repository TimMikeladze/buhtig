import type { BranchProtection, PullRequest, Review, ReviewEvent } from "./types.ts";
import { matchesBranch } from "./repo-paths.ts";

export type PullState = "open" | "closed" | "merged";
export type PullFilterState = "open" | "closed" | "merged";

export const pullState = (pr: Pick<PullRequest, "state" | "merged">): PullState => (pr.merged ? "merged" : pr.state);

/** `main...fix/typo` -> base and head. Branch names never contain `...`, so the first one splits. */
export function parseCompareRange(range: string): { base: string; head: string } | null {
  const at = range.indexOf("...");
  if (at <= 0) return null;
  const base = range.slice(0, at);
  const head = range.slice(at + 3);
  if (!head) return null;
  return { base, head };
}

export const compareHref = (owner: string, repo: string, base: string, head: string): string =>
  `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${[base, head].map((r) => r.split("/").map(encodeURIComponent).join("/")).join("...")}`;

export type Tone = "ok" | "warn" | "error";

export interface MergeCheck {
  id: "mergeable" | "approvals" | "changes" | "protection";
  label: string;
  detail: string;
  tone: Tone;
  /** Where the check comes from, shown right-aligned and muted. */
  rule?: string;
}

export interface MergeStatus {
  /** Whether the merge button should be offered as ready. The server still decides. */
  ready: boolean;
  /** Worst tone across the checks, for the box header icon. */
  tone: Tone;
  headline: string;
  checks: MergeCheck[];
}

/** The strictest protection rule that matches `branch`: highest approval requirement wins. */
export function protectionFor(protections: BranchProtection[] | undefined, branch: string): { required: number; requirePr: boolean; forcePushBlocked: boolean; pattern: string } | null {
  const matching = (protections ?? []).filter((p) => matchesBranch(p.pattern, branch));
  if (matching.length === 0) return null;
  return {
    required: Math.max(...matching.map((p) => p.required_approvals)),
    requirePr: matching.some((p) => p.require_pr),
    forcePushBlocked: matching.some((p) => p.block_force_push),
    pattern: matching[0]!.pattern,
  };
}

/**
 * Summarises whether an open pull request can merge: conflicts, approvals against protection, outstanding change requests.
 * `protections` undefined means the rules couldn't be read (they're admin-only), so the approval requirement is unknown, not zero.
 */
export function mergeStatus(pr: PullRequest, protections: BranchProtection[] | undefined): MergeStatus {
  const rule = protectionFor(protections, pr.base.ref);
  const checks: MergeCheck[] = [];

  if (pr.mergeable_state === "conflict") {
    const files = pr.conflicting_files ?? [];
    checks.push({ id: "mergeable", label: "Mergeable", detail: files.length ? `conflicts in ${files.join(", ")}` : "has conflicts", tone: "error" });
  } else if (pr.mergeable_state === "clean") {
    checks.push({ id: "mergeable", label: "Mergeable", detail: "no conflicts", tone: "ok", rule: `vs ${pr.base.ref}` });
  } else {
    checks.push({ id: "mergeable", label: "Mergeable", detail: "could not be determined", tone: "warn" });
  }

  const required = rule?.required ?? 0;
  if (protections === undefined) {
    checks.push({ id: "approvals", label: "Approvals", detail: pr.approvals > 0 ? `${pr.approvals} given, requirement checked when merging` : "checked when merging", tone: "warn" });
  } else if (rule && required > 0) {
    checks.push({ id: "approvals", label: "Approvals", detail: `${pr.approvals} of ${required} required`, tone: pr.approvals >= required ? "ok" : "error", rule: `protection on ${rule.pattern}` });
  } else {
    checks.push({ id: "approvals", label: "Approvals", detail: pr.approvals > 0 ? `${pr.approvals} given` : "none required", tone: "ok" });
  }

  checks.push({
    id: "changes",
    label: "Requested changes",
    detail: pr.changes_requested > 0 ? `${pr.changes_requested} outstanding` : "none active",
    tone: pr.changes_requested > 0 ? "warn" : "ok",
  });

  if (rule?.requirePr) checks.push({ id: "protection", label: "Protection", detail: `changes to ${pr.base.ref} need a pull request`, tone: "ok" });

  const blocked = checks.find((c) => c.tone === "error");
  const ready = !blocked;
  const warned = checks.some((c) => c.tone === "warn");
  const headline = blocked
    ? blocked.id === "mergeable"
      ? "This branch has conflicts that must be resolved"
      : "Merging is blocked"
    : pr.changes_requested > 0
      ? "Changes were requested on this pull request"
      : warned
        ? "No conflicts; the server checks the rest when merging"
        : "This branch can be merged";
  return { ready, tone: blocked ? "error" : warned ? "warn" : "ok", headline, checks };
}

export const REVIEW_LABEL: Record<Review["state"], string> = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed" };

/** Reviewers in first-review order with the standing of their latest approve / request-changes (comments don't change standing). */
export function reviewerStandings(reviews: Review[]): { username: string; state: "approved" | "changes_requested" | "commented" }[] {
  const order: string[] = [];
  const latest = new Map<string, "approved" | "changes_requested" | "commented">();
  for (const r of reviews) {
    const name = r.user.username;
    if (!latest.has(name)) order.push(name);
    if (r.state === "APPROVED") latest.set(name, "approved");
    else if (r.state === "CHANGES_REQUESTED") latest.set(name, "changes_requested");
    else if (!latest.has(name)) latest.set(name, "commented");
  }
  return order.map((username) => ({ username, state: latest.get(username)! }));
}

/** Can the caller submit this kind of review? Approving or requesting changes needs write access and someone else's PR. */
export function canReview(event: ReviewEvent, permission: string | undefined, isAuthor: boolean): boolean {
  if (event === "COMMENT") return permission !== undefined && permission !== "none";
  return !isAuthor && (permission === "write" || permission === "admin");
}

export const defaultMergeTitle = (pr: Pick<PullRequest, "number" | "title" | "head">, method: "merge" | "squash", owner?: string): string =>
  method === "merge" ? `Merge pull request #${pr.number} from ${owner ? `${owner}/` : ""}${pr.head.ref}` : `${pr.title} (#${pr.number})`;
