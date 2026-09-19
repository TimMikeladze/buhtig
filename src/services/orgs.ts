import type { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { isValidOwner, repoPath } from "../git/exec.ts";
import type { OrgRole } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { getUserByUsername, type User } from "./users.ts";
import { isReservedName } from "../api/session.ts";

export interface Org {
  id: number;
  name: string;
  description: string;
  created_at: string;
}

export interface OrgMember {
  username: string;
  user_id: number;
  role: OrgRole;
  created_at: string;
}

/** Users and orgs share one namespace (`repos/<owner>/...`), matched case-insensitively. */
export interface Owner {
  kind: "user" | "org";
  id: number;
  name: string;
}

export function resolveOwner(db: Database, name: string): Owner | null {
  const user = db.query<{ id: number; username: string }, [string]>("SELECT id, username FROM users WHERE username = ?").get(name);
  if (user) return { kind: "user", id: user.id, name: user.username };
  const org = db.query<{ id: number; name: string }, [string]>("SELECT id, name FROM orgs WHERE name = ?").get(name);
  return org ? { kind: "org", id: org.id, name: org.name } : null;
}

export function getOrg(db: Database, name: string): Org | null {
  return db.query<Org, [string]>("SELECT id, name, description, created_at FROM orgs WHERE name = ?").get(name);
}

export function getOrgById(db: Database, id: number): Org | null {
  return db.query<Org, [number]>("SELECT id, name, description, created_at FROM orgs WHERE id = ?").get(id);
}

export function getOrgRole(db: Database, orgId: number, userId: number): OrgRole | null {
  const row = db.query<{ role: OrgRole }, [number, number]>("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?").get(orgId, userId);
  return row?.role ?? null;
}

/** Orgs the user belongs to, by name. */
export function listOrgsForUser(db: Database, userId: number): Org[] {
  return db
    .query<Org, [number]>(
      `SELECT o.id, o.name, o.description, o.created_at FROM orgs o
       JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ? ORDER BY o.name`,
    )
    .all(userId);
}

/** Creates the org and makes `creator` its first owner. */
export function createOrg(db: Database, creator: User, input: { name: string; description?: string }): Org {
  if (!isValidOwner(input.name)) {
    throw new ServiceError("invalid", "org name must be 1-39 characters: letters, digits, '-' and '_', starting with a letter or digit");
  }
  if (isReservedName(input.name)) {
    throw new ServiceError("conflict", `the name ${input.name} is reserved`);
  }
  if (resolveOwner(db, input.name)) throw new ServiceError("conflict", `the name ${input.name} is taken`);
  return db.transaction(() => {
    const org = db
      .query<Org, [string, string]>("INSERT INTO orgs (name, description) VALUES (?, ?) RETURNING id, name, description, created_at")
      .get(input.name, input.description ?? "") as Org;
    db.query("INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'owner')").run(org.id, creator.id);
    return org;
  })();
}

export function updateOrg(db: Database, org: Org, patch: { description?: string }): Org {
  const description = patch.description ?? org.description;
  return db
    .query<Org, [string, number]>("UPDATE orgs SET description = ? WHERE id = ? RETURNING id, name, description, created_at")
    .get(description, org.id) as Org;
}

/** Deletes the org with its teams, memberships and repos, including the repos on disk. */
export async function deleteOrg(db: Database, dataDir: string, org: Org): Promise<void> {
  const names = db.query<{ name: string }, [number]>("SELECT name FROM repos WHERE owner_org_id = ?").all(org.id).map((r) => r.name);
  db.query("DELETE FROM orgs WHERE id = ?").run(org.id);
  for (const name of names) await rm(repoPath(dataDir, org.name, name), { recursive: true, force: true });
  if (names.length) await rm(dirname(repoPath(dataDir, org.name, names[0] as string)), { recursive: true, force: true });
}

export function listMembers(db: Database, orgId: number): OrgMember[] {
  return db
    .query<OrgMember, [number]>(
      `SELECT u.username, m.user_id, m.role, m.created_at FROM org_members m
       JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY u.username`,
    )
    .all(orgId);
}

function ownerCount(db: Database, orgId: number): number {
  return (db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'owner'").get(orgId) as { n: number }).n;
}

/** Adds the user or changes their role. The last owner cannot be demoted. */
export function setMember(db: Database, org: Org, username: string, role: OrgRole): OrgMember {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  const current = getOrgRole(db, org.id, user.id);
  if (current === "owner" && role !== "owner" && ownerCount(db, org.id) <= 1) {
    throw new ServiceError("conflict", "an org must keep at least one owner");
  }
  db.query(
    `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, ?)
     ON CONFLICT (org_id, user_id) DO UPDATE SET role = excluded.role`,
  ).run(org.id, user.id, role);
  return listMembers(db, org.id).find((m) => m.user_id === user.id) as OrgMember;
}

/** Removes the user from the org and from all of its teams. The last owner cannot be removed. */
export function removeMember(db: Database, org: Org, user: User): void {
  const role = getOrgRole(db, org.id, user.id);
  if (!role) throw new ServiceError("not_found", `${user.username} is not a member of ${org.name}`);
  if (role === "owner" && ownerCount(db, org.id) <= 1) throw new ServiceError("conflict", "an org must keep at least one owner");
  db.transaction(() => {
    db.query("DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teams WHERE org_id = ?)").run(user.id, org.id);
    db.query("DELETE FROM org_members WHERE org_id = ? AND user_id = ?").run(org.id, user.id);
  })();
}
