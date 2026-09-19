/** The one place repo access is decided. Pure: no database, no I/O; callers gather the facts and pass them in. */

export type Grant = "read" | "write" | "admin";
export type Permission = "none" | Grant;
export type Visibility = "private" | "internal" | "public";
export type OrgRole = "owner" | "member";

export const PERMISSION_RANK: Record<Permission, number> = { none: 0, read: 1, write: 2, admin: 3 };

export interface PermActor {
  id: number;
}

export interface PermRepo {
  visibility: Visibility;
  /** Set when a user owns the repo. */
  ownerUserId: number | null;
  /** Set when an org owns the repo. */
  ownerOrgId: number | null;
}

/** What the database knows about this actor's relation to this repo. Ignored for anonymous actors. */
export interface PermFacts {
  /** The actor's role in the owning org; null when not a member (or the repo is user-owned). */
  orgRole: OrgRole | null;
  /** Grants on this repo from every team the actor belongs to. */
  teamGrants: Grant[];
  /** The actor's direct collaborator grant, if any. */
  collaborator: Grant | null;
}

export const NO_FACTS: PermFacts = { orgRole: null, teamGrants: [], collaborator: null };

export function maxPermission(...list: Permission[]): Permission {
  let best: Permission = "none";
  for (const p of list) if (PERMISSION_RANK[p] > PERMISSION_RANK[best]) best = p;
  return best;
}

/** True when `have` is at least `need`. */
export function atLeast(have: Permission, need: Permission): boolean {
  return PERMISSION_RANK[have] >= PERMISSION_RANK[need];
}

/**
 * Permission on a repo = max of: repo owner (admin), org owner (admin), team grants, direct collaborator,
 * and what the visibility gives everyone (public: anyone reads; internal: any signed-in user reads).
 * Private repos give nothing by themselves. Org membership alone grants nothing either.
 */
export function repoPermission(actor: PermActor | null, repo: PermRepo, facts: PermFacts = NO_FACTS): Permission {
  if (!actor) return repo.visibility === "public" ? "read" : "none";
  const found: Permission[] = [];
  if (repo.visibility === "public" || repo.visibility === "internal") found.push("read");
  if (repo.ownerUserId !== null && repo.ownerUserId === actor.id) found.push("admin");
  if (repo.ownerOrgId !== null && facts.orgRole === "owner") found.push("admin");
  found.push(...facts.teamGrants);
  if (facts.collaborator) found.push(facts.collaborator);
  return maxPermission("none", ...found);
}
