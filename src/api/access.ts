import type { Context } from "hono";
import { atLeast, type OrgRole, type Permission } from "../perm.ts";
import type { AppContext, AppEnv } from "../server.ts";
import { getOrg, getOrgById, getOrgRole, type Org } from "../services/orgs.ts";
import { getRepo, permissionFor, type Repo } from "../services/repos.ts";
import { getTeam, type Team } from "../services/teams.ts";
import type { User } from "../services/users.ts";
import { forbidden, notFound, unauthorized } from "./errors.ts";

type C = Context<AppEnv>;

export const ctxOf = (c: C): AppContext => c.get("ctx");

/** The signed-in caller, or null for an anonymous request. */
export const callerOf = (c: C): User | null => c.get("auth")?.user ?? null;

export function parseId(raw: string | undefined): number {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw notFound();
  return id;
}

/** Better Auth ids are opaque strings; an empty one is a 404, not a lookup. */
export function parseTextId(raw: string | undefined): string {
  const id = (raw ?? "").trim();
  if (!id || id.length > 64) throw notFound();
  return id;
}

export function loadOrg(c: C, name: string | undefined): Org {
  const org = getOrg(ctxOf(c).db, name ?? "");
  if (!org) throw notFound("Org not found");
  return org;
}

/** The org for routes only members may see: anonymous is 401, a non-member is 403. Returns the caller's role. */
export function requireOrgMember(c: C, org: Org): { user: User; role: OrgRole } {
  const user = callerOf(c);
  if (!user) throw unauthorized();
  const role = getOrgRole(ctxOf(c).db, org.id, user.id);
  if (!role) throw forbidden("You are not a member of this org");
  return { user, role };
}

/** Org owners only: anonymous is 401, anyone else 403. */
export function requireOrgOwner(c: C, org: Org): User {
  const { user, role } = requireOrgMember(c, org);
  if (role !== "owner") throw forbidden("Org owner access required");
  return user;
}

/** A team and its org. Teams are visible only to org members; everyone else gets 404. */
export function loadTeam(c: C, rawId: string | undefined, need: "member" | "owner"): { team: Team; org: Org; user: User } {
  const user = callerOf(c);
  if (!user) throw unauthorized();
  const { db } = ctxOf(c);
  const team = getTeam(db, parseTextId(rawId));
  const org = team ? getOrgById(db, team.org_id) : null;
  const role = org ? getOrgRole(db, org.id, user.id) : null;
  if (!team || !org || !role) throw notFound("Team not found");
  if (need === "owner" && role !== "owner") throw forbidden("Org owner access required");
  return { team, org, user };
}

/**
 * Loads a repo and checks the caller's permission through perm.ts.
 * A repo the caller can't read is a 404; readable but below `need` is 403 (401 when anonymous).
 */
export function requireRepo(c: C, owner: string | undefined, name: string | undefined, need: Permission = "read"): { repo: Repo; permission: Permission; user: User | null } {
  const { db } = ctxOf(c);
  const user = callerOf(c);
  const repo = getRepo(db, owner ?? "", name ?? "");
  const permission = repo ? permissionFor(db, user, repo) : "none";
  if (!repo || permission === "none") throw notFound("Repository not found");
  if (!atLeast(permission, need)) throw user ? forbidden(`${need} access required`) : unauthorized();
  return { repo, permission, user };
}
