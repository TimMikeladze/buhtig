import type { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { isValidOwner, repoPath } from "../git/exec.ts";
import type { OrgRole } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { newId } from "./ids.ts";
import { isReservedName } from "./names.ts";
import { indexText } from "./search-index.ts";
import { getUserByUsername, type User } from "./users.ts";

/**
 * Orgs are Better Auth's `organization` plugin: `organization`, `member`, `team`, `teamMember` and `invitation`.
 * buhtig reads and writes those tables directly (one source of truth), and the plugin's own routes see the same rows.
 * `organization.slug` is the name in URLs and on disk; `organization.name` is kept equal to it.
 */
export interface Org {
  id: string;
  name: string;
  description: string;
  created_at: string;
}

export interface OrgMember {
  username: string;
  user_id: string;
  role: OrgRole;
  created_at: string;
}

interface OrgRow {
  id: string;
  slug: string;
  description: string | null;
  createdAt: string;
}

const SELECT_ORG = "SELECT id, slug, description, createdAt FROM organization";

function toOrg(row: OrgRow): Org {
  return { id: row.id, name: row.slug, description: row.description ?? "", created_at: row.createdAt };
}

/** Users and orgs share one namespace (`repos/<owner>/...`), matched case-insensitively. */
export interface Owner {
  kind: "user" | "org";
  id: string;
  name: string;
}

export function resolveOwner(db: Database, name: string): Owner | null {
  const user = getUserByUsername(db, name);
  if (user) return { kind: "user", id: user.id, name: user.username };
  const org = getOrg(db, name);
  return org ? { kind: "org", id: org.id, name: org.name } : null;
}

export function getOrg(db: Database, name: string): Org | null {
  const row = db.query<OrgRow, [string]>(`${SELECT_ORG} WHERE slug = ?`).get(name.toLowerCase());
  return row ? toOrg(row) : null;
}

export function getOrgById(db: Database, id: string): Org | null {
  const row = db.query<OrgRow, [string]>(`${SELECT_ORG} WHERE id = ?`).get(id);
  return row ? toOrg(row) : null;
}

export function getOrgRole(db: Database, orgId: string, userId: string): OrgRole | null {
  const row = db
    .query<{ role: string }, [string, string]>("SELECT role FROM member WHERE organizationId = ? AND userId = ?")
    .get(orgId, userId);
  if (!row) return null;
  return row.role === "owner" ? "owner" : "member";
}

/** Orgs the user belongs to, by name. */
export function listOrgsForUser(db: Database, userId: string): Org[] {
  return db
    .query<OrgRow, [string]>(
      `SELECT o.id, o.slug, o.description, o.createdAt FROM organization o
       JOIN member m ON m.organizationId = o.id WHERE m.userId = ? ORDER BY o.slug`,
    )
    .all(userId)
    .map(toOrg);
}

/** Creates the org and makes `creator` its first owner. */
export function createOrg(db: Database, creator: User, input: { name: string; description?: string }): Org {
  if (!isValidOwner(input.name)) {
    throw new ServiceError("invalid", "org name must be 1-39 characters: letters, digits, '-' and '_', starting with a letter or digit");
  }
  if (isReservedName(input.name)) throw new ServiceError("conflict", `the name ${input.name} is reserved`);
  if (resolveOwner(db, input.name)) throw new ServiceError("conflict", `the name ${input.name} is taken`);
  const now = new Date().toISOString();
  return db.transaction(() => {
    const id = newId();
    db.query("INSERT INTO organization (id, name, slug, description, createdAt, metadata) VALUES (?, ?, ?, ?, ?, NULL)").run(
      id,
      input.name,
      input.name.toLowerCase(),
      input.description ?? "",
      now,
    );
      db.query("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'owner', ?)").run(
        newId(),
        id,
        creator.id,
        now,
      );
      const org = getOrgById(db, id) as Org;
      // Org.name is kept equal to the slug; indexed under the slug so search matches URLs.
      indexText(db, { kind: "org", item_id: id, repo_id: null, title: org.name, body: org.description, updated_at: now });
      return org;
    })();
  }

export function updateOrg(db: Database, org: Org, patch: { description?: string }): Org {
  db.query("UPDATE organization SET description = ? WHERE id = ?").run(patch.description ?? org.description, org.id);
  return getOrgById(db, org.id) as Org;
}

/** Deletes the org with its teams, memberships, invitations and repos, including the repos on disk. */
export async function deleteOrg(db: Database, dataDir: string, org: Org): Promise<void> {
  const names = db.query<{ name: string }, [string]>("SELECT name FROM repos WHERE owner_org_id = ?").all(org.id).map((r) => r.name);
  db.transaction(() => {
    db.query("DELETE FROM teamMember WHERE teamId IN (SELECT id FROM team WHERE organizationId = ?)").run(org.id);
    db.query("DELETE FROM team WHERE organizationId = ?").run(org.id);
    db.query("DELETE FROM invitation WHERE organizationId = ?").run(org.id);
    db.query("DELETE FROM member WHERE organizationId = ?").run(org.id);
    db.query("DELETE FROM organization WHERE id = ?").run(org.id);
  })();
  for (const name of names) await rm(repoPath(dataDir, org.name, name), { recursive: true, force: true });
  if (names.length) await rm(dirname(repoPath(dataDir, org.name, names[0] as string)), { recursive: true, force: true });
}

export function listMembers(db: Database, orgId: string): OrgMember[] {
  return db
    .query<{ username: string; displayUsername: string | null; user_id: string; role: string; created_at: string }, [string]>(
      `SELECT u.username, u.displayUsername, m.userId AS user_id, m.role, m.createdAt AS created_at FROM member m
       JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY u.username`,
    )
    .all(orgId)
    .map((r) => ({
      username: r.displayUsername || r.username,
      user_id: r.user_id,
      role: r.role === "owner" ? ("owner" as const) : ("member" as const),
      created_at: r.created_at,
    }));
}

function ownerCount(db: Database, orgId: string): number {
  const row = db
    .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM member WHERE organizationId = ? AND role = 'owner'")
    .get(orgId) as { n: number };
  return row.n;
}

/** Adds the user or changes their role. The last owner cannot be demoted. */
export function setMember(db: Database, org: Org, username: string, role: OrgRole): OrgMember {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  const current = getOrgRole(db, org.id, user.id);
  if (current === "owner" && role !== "owner" && ownerCount(db, org.id) <= 1) {
    throw new ServiceError("conflict", "an org must keep at least one owner");
  }
  if (current) db.query("UPDATE member SET role = ? WHERE organizationId = ? AND userId = ?").run(role, org.id, user.id);
  else {
    db.query("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)").run(
      newId(),
      org.id,
      user.id,
      role,
      new Date().toISOString(),
    );
  }
  return listMembers(db, org.id).find((m) => m.user_id === user.id) as OrgMember;
}

/** Removes the user from the org and from all of its teams. The last owner cannot be removed. */
export function removeMember(db: Database, org: Org, user: User): void {
  const role = getOrgRole(db, org.id, user.id);
  if (!role) throw new ServiceError("not_found", `${user.username} is not a member of ${org.name}`);
  if (role === "owner" && ownerCount(db, org.id) <= 1) throw new ServiceError("conflict", "an org must keep at least one owner");
  db.transaction(() => {
    db.query("DELETE FROM teamMember WHERE userId = ? AND teamId IN (SELECT id FROM team WHERE organizationId = ?)").run(user.id, org.id);
    db.query(
      `UPDATE team SET memberCount = (SELECT COUNT(*) FROM teamMember WHERE teamId = team.id) WHERE organizationId = ?`,
    ).run(org.id);
    db.query("DELETE FROM member WHERE organizationId = ? AND userId = ?").run(org.id, user.id);
  })();
}
