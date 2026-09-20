import type { Database } from "bun:sqlite";
import type { OrgRole } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { newId } from "./ids.ts";
import { getOrgById, getOrgRole, type Org } from "./orgs.ts";
import { getUserByUsername, type User } from "./users.ts";

/**
 * Org invitations, in Better Auth's `invitation` table. buhtig has no mail, so an invitation is an in-app request:
 * the invitee sees it on `/invitations` and accepts or rejects it. Invitations are matched by email, as the plugin does.
 */
export type InvitationStatus = "pending" | "accepted" | "rejected" | "canceled";

export interface Invitation {
  id: string;
  org: string;
  email: string;
  username: string | null;
  role: OrgRole;
  status: InvitationStatus;
  expires_at: string;
  created_at: string;
  inviter: string | null;
}

const INVITE_DAYS = 14;

interface InvitationRow {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  inviterId: string | null;
  inviter_username: string | null;
  inviter_display: string | null;
  invitee_username: string | null;
  invitee_display: string | null;
}

const SELECT_INVITE = `
  SELECT i.id, i.organizationId, i.email, i.role, i.status, i.expiresAt, i.createdAt, i.inviterId,
         inviter.username AS inviter_username, inviter.displayUsername AS inviter_display,
         invitee.username AS invitee_username, invitee.displayUsername AS invitee_display
  FROM invitation i
  LEFT JOIN user inviter ON inviter.id = i.inviterId
  LEFT JOIN user invitee ON invitee.email = i.email COLLATE NOCASE`;

function toInvitation(db: Database, row: InvitationRow): Invitation {
  const org = getOrgById(db, row.organizationId);
  return {
    id: row.id,
    org: org?.name ?? "",
    email: row.email,
    username: row.invitee_display || row.invitee_username,
    role: row.role === "owner" ? "owner" : "member",
    status: expired(row) ? "canceled" : (row.status as InvitationStatus),
    expires_at: row.expiresAt,
    created_at: row.createdAt,
    inviter: row.inviter_display || row.inviter_username,
  };
}

function expired(row: { status: string; expiresAt: string }): boolean {
  return row.status === "pending" && Date.parse(row.expiresAt) <= Date.now();
}

export function listOrgInvitations(db: Database, org: Org): Invitation[] {
  return db
    .query<InvitationRow, [string]>(`${SELECT_INVITE} WHERE i.organizationId = ? ORDER BY i.createdAt DESC`)
    .all(org.id)
    .map((r) => toInvitation(db, r));
}

/** Pending invitations addressed to this user, newest first. */
export function listUserInvitations(db: Database, user: User): Invitation[] {
  return db
    .query<InvitationRow, [string]>(
      `${SELECT_INVITE} WHERE i.email = ? COLLATE NOCASE AND i.status = 'pending' ORDER BY i.createdAt DESC`,
    )
    .all(user.email)
    .map((r) => toInvitation(db, r))
    .filter((i) => i.status === "pending");
}

export function getInvitation(db: Database, id: string): InvitationRow | null {
  return db.query<InvitationRow, [string]>(`${SELECT_INVITE} WHERE i.id = ?`).get(id);
}

/** Invites an existing user to the org. Re-inviting someone with a pending invitation refreshes it. */
export function inviteMember(db: Database, org: Org, inviter: User, username: string, role: OrgRole): Invitation {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  if (getOrgRole(db, org.id, user.id)) throw new ServiceError("conflict", `${user.username} is already a member of ${org.name}`);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const existing = db
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM invitation WHERE organizationId = ? AND email = ? COLLATE NOCASE AND status = 'pending'",
    )
    .get(org.id, user.email);
  const id = existing?.id ?? newId();
  if (existing) {
    db.query("UPDATE invitation SET role = ?, expiresAt = ?, inviterId = ? WHERE id = ?").run(role, expiresAt, inviter.id, id);
  } else {
    db.query(
      "INSERT INTO invitation (id, organizationId, email, role, teamId, status, expiresAt, createdAt, inviterId) VALUES (?, ?, ?, ?, NULL, 'pending', ?, ?, ?)",
    ).run(id, org.id, user.email, role, expiresAt, now.toISOString(), inviter.id);
  }
  return toInvitation(db, getInvitation(db, id) as InvitationRow);
}

function requirePending(db: Database, id: string): InvitationRow {
  const row = getInvitation(db, id);
  if (!row) throw new ServiceError("not_found", "invitation not found");
  if (row.status !== "pending" || expired(row)) throw new ServiceError("conflict", "that invitation is no longer pending");
  return row;
}

/** The invitee accepts: they join the org with the invited role. */
export function acceptInvitation(db: Database, user: User, id: string): Invitation {
  const row = requirePending(db, id);
  if (row.email.toLowerCase() !== user.email.toLowerCase()) throw new ServiceError("not_found", "invitation not found");
  db.transaction(() => {
    if (!getOrgRole(db, row.organizationId, user.id)) {
      db.query("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)").run(
        newId(),
        row.organizationId,
        user.id,
        row.role === "owner" ? "owner" : "member",
        new Date().toISOString(),
      );
    }
    db.query("UPDATE invitation SET status = 'accepted' WHERE id = ?").run(id);
  })();
  return toInvitation(db, getInvitation(db, id) as InvitationRow);
}

export function rejectInvitation(db: Database, user: User, id: string): Invitation {
  const row = requirePending(db, id);
  if (row.email.toLowerCase() !== user.email.toLowerCase()) throw new ServiceError("not_found", "invitation not found");
  db.query("UPDATE invitation SET status = 'rejected' WHERE id = ?").run(id);
  return toInvitation(db, getInvitation(db, id) as InvitationRow);
}

/** An owner withdraws an invitation. */
export function cancelInvitation(db: Database, org: Org, id: string): void {
  const row = getInvitation(db, id);
  if (!row || row.organizationId !== org.id) throw new ServiceError("not_found", "invitation not found");
  db.query("UPDATE invitation SET status = 'canceled' WHERE id = ?").run(id);
}
