import type { Database } from "bun:sqlite";
import type { Grant } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import type { Org } from "./orgs.ts";
import type { Repo } from "./repos.ts";
import { getUserByUsername } from "./users.ts";

export interface Team {
  id: number;
  org_id: number;
  name: string;
  description: string;
  created_at: string;
}

export interface TeamMember {
  username: string;
  user_id: number;
  created_at: string;
}

export interface TeamRepoGrant {
  owner: string;
  name: string;
  repo_id: number;
  permission: Grant;
}

const TEAM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/;

export function getTeam(db: Database, id: number): Team | null {
  return db.query<Team, [number]>("SELECT * FROM teams WHERE id = ?").get(id);
}

export function listTeams(db: Database, orgId: number): Team[] {
  return db.query<Team, [number]>("SELECT * FROM teams WHERE org_id = ? ORDER BY name").all(orgId);
}

export function createTeam(db: Database, org: Org, input: { name: string; description?: string }): Team {
  if (!TEAM_NAME_RE.test(input.name)) {
    throw new ServiceError("invalid", "team name must be 1-60 characters: letters, digits, '-', '_' and '.', starting with a letter or digit");
  }
  if (db.query("SELECT 1 FROM teams WHERE org_id = ? AND name = ?").get(org.id, input.name)) {
    throw new ServiceError("conflict", `team ${input.name} already exists in ${org.name}`);
  }
  return db
    .query<Team, [number, string, string]>("INSERT INTO teams (org_id, name, description) VALUES (?, ?, ?) RETURNING *")
    .get(org.id, input.name, input.description ?? "") as Team;
}

export function updateTeam(db: Database, team: Team, patch: { name?: string; description?: string }): Team {
  const name = patch.name ?? team.name;
  if (name !== team.name) {
    if (!TEAM_NAME_RE.test(name)) throw new ServiceError("invalid", "team name is not valid");
    const clash = db.query<{ id: number }, [number, string]>("SELECT id FROM teams WHERE org_id = ? AND name = ?").get(team.org_id, name);
    if (clash && clash.id !== team.id) throw new ServiceError("conflict", `team ${name} already exists`);
  }
  return db
    .query<Team, [string, string, number]>("UPDATE teams SET name = ?, description = ? WHERE id = ? RETURNING *")
    .get(name, patch.description ?? team.description, team.id) as Team;
}

export function deleteTeam(db: Database, team: Team): void {
  db.query("DELETE FROM teams WHERE id = ?").run(team.id);
}

export function listTeamMembers(db: Database, teamId: number): TeamMember[] {
  return db
    .query<TeamMember, [number]>(
      `SELECT u.username, m.user_id, m.created_at FROM team_members m
       JOIN users u ON u.id = m.user_id WHERE m.team_id = ? ORDER BY u.username`,
    )
    .all(teamId);
}

/** Adds the user to the team; a user who is not yet in the org joins it as a plain member. */
export function addTeamMember(db: Database, team: Team, username: string): TeamMember {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  db.transaction(() => {
    db.query("INSERT OR IGNORE INTO org_members (org_id, user_id, role) VALUES (?, ?, 'member')").run(team.org_id, user.id);
    db.query("INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)").run(team.id, user.id);
  })();
  return listTeamMembers(db, team.id).find((m) => m.user_id === user.id) as TeamMember;
}

export function removeTeamMember(db: Database, team: Team, username: string): void {
  const user = getUserByUsername(db, username);
  const res = user ? db.query("DELETE FROM team_members WHERE team_id = ? AND user_id = ?").run(team.id, user.id) : null;
  if (!res || res.changes === 0) throw new ServiceError("not_found", `${username} is not on this team`);
}

export function listTeamRepos(db: Database, teamId: number): TeamRepoGrant[] {
  return db
    .query<TeamRepoGrant, [number]>(
      `SELECT o.name AS owner, r.name AS name, r.id AS repo_id, tr.permission FROM team_repos tr
       JOIN repos r ON r.id = tr.repo_id JOIN orgs o ON o.id = r.owner_org_id
       WHERE tr.team_id = ? ORDER BY o.name, r.name`,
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
