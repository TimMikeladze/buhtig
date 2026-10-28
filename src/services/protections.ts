import type { Database } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { git } from "../git/exec.ts";
import type { AppContext } from "../server.ts";
import { ServiceError } from "./errors.ts";
import type { RefUpdate } from "./pushes.ts";
import { repoDir, type Repo } from "./repos.ts";

export interface BranchProtection {
  id: number;
  pattern: string;
  block_force_push: boolean;
  block_deletion: boolean;
  require_pr: boolean;
  required_approvals: number;
  require_codeowners: boolean;
  created_at: string;
}

export interface NewProtection {
  pattern: string;
  block_force_push?: boolean;
  block_deletion?: boolean;
  require_pr?: boolean;
  required_approvals?: number;
  /** Changed files need an approving review from one of their CODEOWNERS owners. */
  require_codeowners?: boolean;
}

export type ProtectionPatch = Partial<Omit<NewProtection, "pattern">>;

interface Row {
  id: number;
  pattern: string;
  block_force_push: number;
  block_deletion: number;
  require_pr: number;
  required_approvals: number;
  require_codeowners: number;
  created_at: string;
}

export const MAX_REQUIRED_APPROVALS = 20;

const toProtection = (r: Row): BranchProtection => ({
  id: r.id,
  pattern: r.pattern,
  block_force_push: r.block_force_push === 1,
  block_deletion: r.block_deletion === 1,
  require_pr: r.require_pr === 1,
  required_approvals: r.required_approvals,
  require_codeowners: r.require_codeowners === 1,
  created_at: r.created_at,
});

/** A pattern is a branch name or a glob: `*` matches within one path segment, `**` across segments, `?` one character. */
export function matchesBranch(pattern: string, branch: string): boolean {
  let previous = new Uint8Array(branch.length + 1);
  let current = new Uint8Array(branch.length + 1);
  previous[0] = 1;
  // Each token visits each branch character once: O(pattern.length * branch.length), without backtracking.
  for (let i = 0; i < pattern.length; i++) {
    const token = pattern[i]!;
    const star = token === "*";
    const acrossSegments = star && pattern[i + 1] === "*";
    if (acrossSegments) i++;
    current[0] = star ? previous[0]! : 0;
    for (let j = 1; j <= branch.length; j++) {
      const char = branch[j - 1]!;
      if (star) {
        current[j] = previous[j]! || ((acrossSegments || char !== "/") ? current[j - 1]! : 0);
      } else {
        const matches = token === "?" ? char !== "/" : token === char;
        current[j] = matches ? previous[j - 1]! : 0;
      }
    }
    [previous, current] = [current, previous];
  }
  return previous[branch.length] === 1;
}

function checkPattern(pattern: string): string {
  const p = pattern.trim();
  if (!/^[A-Za-z0-9._\/*?-]{1,200}$/.test(p) || p.startsWith("-") || p.startsWith("/") || p.includes("..")) {
    throw new ServiceError("invalid", "pattern must be a branch name or glob (letters, digits, . _ - / * ?), at most 200 characters");
  }
  return p;
}

function checkApprovals(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > MAX_REQUIRED_APPROVALS) {
    throw new ServiceError("invalid", `required_approvals must be an integer from 0 to ${MAX_REQUIRED_APPROVALS}`);
  }
  return n;
}

export function listProtections(db: Database, repoId: number): BranchProtection[] {
  return db.query<Row, [number]>("SELECT * FROM branch_protections WHERE repo_id = ? ORDER BY id").all(repoId).map(toProtection);
}

export function getProtection(db: Database, repoId: number, id: number): BranchProtection {
  const row = db.query<Row, [number, number]>("SELECT * FROM branch_protections WHERE repo_id = ? AND id = ?").get(repoId, id);
  if (!row) throw new ServiceError("not_found", "branch protection not found");
  return toProtection(row);
}

export function createProtection(db: Database, repoId: number, input: NewProtection): BranchProtection {
  const pattern = checkPattern(input.pattern);
  const approvals = checkApprovals(input.required_approvals ?? 0);
  if (db.query("SELECT 1 FROM branch_protections WHERE repo_id = ? AND pattern = ?").get(repoId, pattern)) {
    throw new ServiceError("conflict", `a rule for ${pattern} already exists`);
  }
  const row = db
    .query<Row, [number, string, number, number, number, number, number]>(
      "INSERT INTO branch_protections (repo_id, pattern, block_force_push, block_deletion, require_pr, required_approvals, require_codeowners) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .get(repoId, pattern, (input.block_force_push ?? true) ? 1 : 0, (input.block_deletion ?? true) ? 1 : 0, input.require_pr ? 1 : 0, approvals, input.require_codeowners ? 1 : 0) as Row;
  return toProtection(row);
}

export function updateProtection(db: Database, repoId: number, id: number, patch: ProtectionPatch): BranchProtection {
  const cur = getProtection(db, repoId, id);
  const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as BranchProtection;
  checkApprovals(next.required_approvals);
  db.query("UPDATE branch_protections SET block_force_push = ?, block_deletion = ?, require_pr = ?, required_approvals = ?, require_codeowners = ? WHERE id = ?").run(
    next.block_force_push ? 1 : 0,
    next.block_deletion ? 1 : 0,
    next.require_pr ? 1 : 0,
    next.required_approvals,
    next.require_codeowners ? 1 : 0,
    id,
  );
  return getProtection(db, repoId, id);
}

export function deleteProtection(db: Database, repoId: number, id: number): void {
  getProtection(db, repoId, id);
  db.query("DELETE FROM branch_protections WHERE id = ?").run(id);
}

/** Every rule that covers `branch`. Rules add up: a flag set by any matching rule applies. */
export function rulesFor(db: Database, repoId: number, branch: string): BranchProtection[] {
  return listProtections(db, repoId).filter((p) => matchesBranch(p.pattern, branch));
}

/** Approving reviews a pull request into `branch` needs before it may merge (the strictest matching rule). */
export function requiredApprovals(db: Database, repoId: number, branch: string): number {
  return Math.max(0, ...rulesFor(db, repoId, branch).map((p) => p.required_approvals));
}

/** True when any rule covering `branch` requires code-owner approval. */
export function requiresCodeowners(db: Database, repoId: number, branch: string): boolean {
  return rulesFor(db, repoId, branch).some((p) => p.require_codeowners);
}

export interface Rejection {
  ref: string;
  message: string;
}

export interface HookReply {
  allowed: boolean;
  rejections: Rejection[];
}

export const EMPTY_HOOK_REPLY: HookReply = { allowed: true, rejections: [] };

/** Env that lets git see a push's quarantined objects; only paths inside the repo's own object store are accepted. */
export function quarantineEnv(repoPath: string, objectDir: string | null, alternates: string | null): Record<string, string> {
  const real = (p: string): string | null => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const root = (real(repoPath) ?? resolve(repoPath)) + sep;
  const safe = (p: string | null): string | null => {
    const r = p ? real(p) : null;
    return r && r.startsWith(root) ? r : null;
  };
  const env: Record<string, string> = {};
  const obj = safe(objectDir);
  if (obj) env.GIT_OBJECT_DIRECTORY = obj;
  const alts = (alternates ?? "").split(":").map(safe).filter((p): p is string => p !== null);
  if (alts.length) env.GIT_ALTERNATE_OBJECT_DIRECTORIES = alts.join(":");
  return env;
}

/**
 * Judges a push against the repo's branch protection. Only `refs/heads/*` is protected. Called by the pre-receive
 * hook before git applies anything, so `env` exposes the not-yet-visible pushed objects.
 */
export async function checkPush(ctx: AppContext, repo: Repo, updates: RefUpdate[], env: Record<string, string> = {}): Promise<Rejection[]> {
  const dir = repoDir(ctx.dataDir, repo);
  const rejections: Rejection[] = [];
  for (const u of updates) {
    if (!u.ref.startsWith("refs/heads/") && !u.ref.startsWith("refs/tags/")) {
      rejections.push({ ref: u.ref, message: "only branch and tag refs may be pushed; this ref is reserved for the server" });
      continue;
    }
    if (!u.ref.startsWith("refs/heads/")) continue;
    const branch = u.ref.slice("refs/heads/".length);
    const rules = rulesFor(ctx.db, repo.id, branch);
    if (rules.length === 0) continue;
    if (u.new === null) {
      if (rules.some((r) => r.block_deletion)) rejections.push({ ref: u.ref, message: `deleting protected branch ${branch} is not allowed` });
      continue;
    }
    if (rules.some((r) => r.require_pr)) {
      rejections.push({ ref: u.ref, message: `protected branch ${branch} requires a pull request; direct pushes are not allowed` });
      continue;
    }
    if (u.old !== null && rules.some((r) => r.block_force_push)) {
      const r = await git(["--git-dir", dir, "merge-base", "--is-ancestor", u.old, u.new], { env });
      if (r.code !== 0) rejections.push({ ref: u.ref, message: `force pushes to protected branch ${branch} are not allowed` });
    }
  }
  return rejections;
}
