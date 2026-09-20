import type { Database } from "bun:sqlite";
import type { Grant } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { newId, teamMembershipKey } from "./ids.ts";
import type { Org } from "./orgs.ts";
import type { Repo } from "./repos.ts";
import { getUserByUsername } from "./users.ts";

/** Teams live in Better Auth's `team` / `teamMember` tables; what a team may do to a repo is buhtig's `team_repos`. */
export interface Team {
  id: string;
  org_id: string;
  name: string;
  description: string;
  created_at: string;
}

export interface TeamMember {
  username: string;
  user_id: string;
  created_at: string;
}

export interface TeamRepoGrant {
  owner: string;
  name: string;
  repo_id: number;
  permission: Grant;
}

interface TeamRow {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  createdAt: string;
}

const SELECT_TEAM = "SELECT id, organizationId, name, description, createdAt FROM team";

function toTeam(row: TeamRow): Team {
  return { id: row.id, org_id: row.organizationId, name: row.name, description: row.description ?? "", created_at: row.createdAt };
}

const TEAM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/;

export function getTeam(db: Database, id: string): Team | null {
  const row = db.query<TeamRow, [string]>(`${SELECT_TEAM} WHERE id = ?`).get(id);
  return row ? toTeam(row) : null;
}

export function listTeams(db: Database, orgId: string): Team[] {
  return db.query<TeamRow, [string]>(`${SELECT_TEAM} WHERE organizationId = ? ORDER BY name`).all(orgId).map(toTeam);
}

export function createTeam(db: Database, org: Org, input: { name: string; description?: string }): Team {
  if (!TEAM_NAME_RE.test(input.name)) {
    throw new ServiceError("invalid", "team name must be 1-60 characters: letters, digits, '-', '_' and '.', starting with a letter or digit");
  }
  if (db.query("SELECT 1 FROM team WHERE organizationId = ? AND name = ? COLLATE NOCASE").get(org.id, input.name)) {
    throw new ServiceError("conflict", `team ${input.name} already exists in ${org.name}`);
  }
  const id = newId();
  const now = new Date().toISOString();
  db.query("INSERT INTO team (id, name, memberCount, organizationId, description, createdAt, updatedAt) VALUES (?, ?, 0, ?, ?, ?, ?)").run(
    id,
    input.name,
    org.id,
    input.description ?? "",
    now,
    now,
  );
  return getTeam(db, id) as Team;
}

export function updateTeam(db: Database, team: Team, patch: { name?: string; description?: string }): Team {
  const name = patch.name ?? team.name;
  if (name !== team.name) {
    if (!TEAM_NAME_RE.test(name)) throw new ServiceError("invalid", "team name is not valid");
    const clash = db
      .query<{ id: string }, [string, string]>("SELECT id FROM team WHERE organizationId = ? AND name = ? COLLATE NOCASE")
      .get(team.org_id, name);
    if (clash && clash.id !== team.id) throw new ServiceError("conflict", `team ${name} already exists`);
  }
  db.query("UPDATE team SET name = ?, description = ?, updatedAt = ? WHERE id = ?").run(
    name,
    patch.description ?? team.description,
    new Date().toISOString(),
    team.id,
  );
  return getTeam(db, team.id) as Team;
}

export function deleteTeam(db: Database, team: Team): void {
  db.transaction(() => {
    db.query("DELETE FROM teamMember WHERE teamId = ?").run(team.id);
    db.query("DELETE FROM team_repos WHERE team_id = ?").run(team.id);
    db.query("DELETE FROM team WHERE id = ?").run(team.id);
  })();
}

export function listTeamMembers(db: Database, teamId: string): TeamMember[] {
  return db
    .query<{ username: string; displayUsername: string | null; user_id: string; created_at: string }, [string]>(
      `SELECT u.username, u.displayUsername, m.userId AS user_id, m.createdAt AS created_at FROM teamMember m
       JOIN user u ON u.id = m.userId WHERE m.teamId = ? ORDER BY u.username`,
    )
    .all(teamId)
    .map((r) => ({ username: r.displayUsername || r.username, user_id: r.user_id, created_at: r.created_at }));
}

function syncMemberCount(db: Database, teamId: string): void {
  db.query("UPDATE team SET memberCount = (SELECT COUNT(*) FROM teamMember WHERE teamId = ?) WHERE id = ?").run(teamId, teamId);
}

/** Adds the user to the team; a user who is not yet in the org joins it as a plain member. */
export async function addTeamMember(db: Database, team: Team, username: string): Promise<TeamMember> {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  const key = await teamMembershipKey(team.id, user.id);
  const now = new Date().toISOString();
  db.transaction(() => {
    const inOrg = db.query("SELECT 1 FROM member WHERE organizationId = ? AND userId = ?").get(team.org_id, user.id);
    if (!inOrg) {
      db.query("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)").run(
        newId(),
        team.org_id,
        user.id,
        now,
      );
    }
    const onTeam = db.query("SELECT 1 FROM teamMember WHERE teamId = ? AND userId = ?").get(team.id, user.id);
    if (!onTeam) {
      db.query("INSERT INTO teamMember (id, teamId, userId, membershipKey, createdAt) VALUES (?, ?, ?, ?, ?)").run(
        newId(),
        team.id,
        user.id,
        key,
        now,
      );
    }
    syncMemberCount(db, team.id);
  })();
  return listTeamMembers(db, team.id).find((m) => m.user_id === user.id) as TeamMember;
}

export function removeTeamMember(db: Database, team: Team, username: string): void {
  const user = getUserByUsername(db, username);
  const res = user ? db.query("DELETE FROM teamMember WHERE teamId = ? AND userId = ?").run(team.id, user.id) : null;
  if (!res || res.changes === 0) throw new ServiceError("not_found", `${username} is not on this team`);
  syncMemberCount(db, team.id);
}

export function listTeamRepos(db: Database, teamId: string): TeamRepoGrant[] {
  return db
    .query<TeamRepoGrant, [string]>(
      `SELECT o.slug AS owner, r.name AS name, r.id AS repo_id, tr.permission FROM team_repos tr
       JOIN repos r ON r.id = tr.repo_id JOIN organization o ON o.id = r.owner_org_id
       WHERE tr.team_id = ? ORDER BY o.slug, r.name`,
    )
    .all(teamId);
}

/** Grants (or changes) the team's permission on a repo that belongs to the team's org. */
export function grantTeamRepo(db: Database, team: Team, org: Org, repo: Repo, permission: Grant): TeamRepoGrant {
  if (repo.owner_org_id !== team.org_id) throw new ServiceError("not_found", `${org.name} has no repo ${repo.name}`);
  db.query(
    `INSERT INTO team_repos (team_id, repo_id, permission) VALUES (?, ?, ?)
     ON CONFLICT (team_id, repo_id) DO UPDATE SET permission = excluded.permission`,
  ).run(team.id, repo.id, permission);
  return { owner: repo.owner, name: repo.name, repo_id: repo.id, permission };
}

export function revokeTeamRepo(db: Database, team: Team, repo: Repo): void {
  if (repo.owner_org_id !== team.org_id) throw new ServiceError("not_found", "the team has no grant on that repo");
  const res = db.query("DELETE FROM team_repos WHERE team_id = ? AND repo_id = ?").run(team.id, repo.id);
  if (res.changes === 0) throw new ServiceError("not_found", "the team has no grant on that repo");
}
