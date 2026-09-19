import type { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { git, isValidRepoName, repoPath } from "../git/exec.ts";
import { ensurePreReceiveHook } from "../git/hooks.ts";
import { repoPermission, type Grant, type Permission, type PermActor, type PermFacts, type Visibility } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import type { Owner } from "./orgs.ts";
import { getUserByUsername } from "./users.ts";

export interface Repo {
  id: number;
  /** Canonical (stored) owner name. */
  owner: string;
  owner_type: "user" | "org";
  owner_user_id: number | null;
  owner_org_id: number | null;
  name: string;
  description: string;
  visibility: Visibility;
  default_branch: string;
  created_at: string;
}

export interface Collaborator {
  username: string;
  user_id: number;
  permission: Grant;
  created_at: string;
}

export const VISIBILITIES = ["private", "internal", "public"] as const;

const REPO_SELECT = `SELECT r.*, COALESCE(u.username, o.name) AS owner,
    CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
  FROM repos r LEFT JOIN users u ON u.id = r.owner_user_id LEFT JOIN orgs o ON o.id = r.owner_org_id`;

export function isValidBranchName(name: string): boolean {
  return (
    /^[A-Za-z0-9._\/-]{1,200}$/.test(name) &&
    !name.startsWith("-") &&
    !name.startsWith("/") &&
    !name.endsWith("/") &&
    !name.endsWith(".") &&
    !name.endsWith(".lock") &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))
  );
}

/** Absolute path of the repo on disk, built from the canonical stored names. */
export function repoDir(dataDir: string, repo: Pick<Repo, "owner" | "name">): string {
  return repoPath(dataDir, repo.owner, repo.name);
}

export function getRepo(db: Database, owner: string, name: string): Repo | null {
  return db
    .query<Repo, [string, string]>(`${REPO_SELECT} WHERE COALESCE(u.username, o.name) = ? COLLATE NOCASE AND r.name = ?`)
    .get(owner, name);
}

export function getRepoById(db: Database, id: number): Repo | null {
  return db.query<Repo, [number]>(`${REPO_SELECT} WHERE r.id = ?`).get(id);
}

export function listReposByOwner(db: Database, owner: Owner): Repo[] {
  const col = owner.kind === "user" ? "r.owner_user_id" : "r.owner_org_id";
  return db.query<Repo, [number]>(`${REPO_SELECT} WHERE ${col} = ? ORDER BY r.name`).all(owner.id);
}

/** Repos the user owns, administers as an org owner, or reaches through a team or a collaborator grant. */
export function listReposForUser(db: Database, userId: number): Repo[] {
  return db
    .query<Repo, [number, number, number, number]>(
      `${REPO_SELECT} WHERE r.owner_user_id = ?
         OR r.owner_org_id IN (SELECT org_id FROM org_members WHERE user_id = ? AND role = 'owner')
         OR r.id IN (SELECT repo_id FROM collaborators WHERE user_id = ?)
         OR r.id IN (SELECT tr.repo_id FROM team_repos tr JOIN team_members tm ON tm.team_id = tr.team_id WHERE tm.user_id = ?)
       ORDER BY owner, r.name`,
    )
    .all(userId, userId, userId, userId);
}

/** Gathers the facts perm.ts needs for one actor and one repo. */
export function loadFacts(db: Database, actorId: number, repo: Repo): PermFacts {
  const orgRole =
    repo.owner_org_id === null
      ? null
      : (db
          .query<{ role: "owner" | "member" }, [number, number]>("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?")
          .get(repo.owner_org_id, actorId)?.role ?? null);
  const teamGrants = db
    .query<{ permission: Grant }, [number, number]>(
      `SELECT tr.permission FROM team_repos tr JOIN team_members tm ON tm.team_id = tr.team_id
       WHERE tr.repo_id = ? AND tm.user_id = ?`,
    )
    .all(repo.id, actorId)
    .map((r) => r.permission);
  const collaborator =
    db.query<{ permission: Grant }, [number, number]>("SELECT permission FROM collaborators WHERE repo_id = ? AND user_id = ?").get(repo.id, actorId)
      ?.permission ?? null;
  return { orgRole, teamGrants, collaborator };
}

/** The actor's permission on the repo (actor null = anonymous). Every route and git endpoint goes through this. */
export function permissionFor(db: Database, actor: PermActor | null, repo: Repo): Permission {
  const facts = actor ? loadFacts(db, actor.id, repo) : undefined;
  return repoPermission(actor, { visibility: repo.visibility, ownerUserId: repo.owner_user_id, ownerOrgId: repo.owner_org_id }, facts);
}

export interface NewRepo {
  name: string;
  description?: string;
  visibility?: Visibility;
  default_branch?: string;
}

/** Creates the row and the bare repo under `repos/<owner>/<name>.git`; rolls the row back if git fails. */
export async function createRepo(db: Database, dataDir: string, owner: Owner, input: NewRepo): Promise<Repo> {
  if (!isValidRepoName(input.name)) {
    throw new ServiceError("invalid", "repo name must be 1-100 characters: letters, digits, '.', '-' and '_', and not end in .git");
  }
  const branch = input.default_branch ?? "main";
  if (!isValidBranchName(branch)) throw new ServiceError("invalid", "default_branch is not a valid branch name");
  const visibility = input.visibility ?? "private";
  const [userId, orgId] = owner.kind === "user" ? [owner.id, null] : [null, owner.id];
  const clash = db
    .query("SELECT 1 FROM repos WHERE name = ? AND (owner_user_id IS ? AND owner_org_id IS ?)")
    .get(input.name, userId, orgId);
  if (clash) throw new ServiceError("conflict", `${owner.name}/${input.name} already exists`);

  const row = db
    .query<{ id: number }, [number | null, number | null, string, string, string, string]>(
      "INSERT INTO repos (owner_user_id, owner_org_id, name, description, visibility, default_branch) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .get(userId, orgId, input.name, input.description ?? "", visibility, branch) as { id: number };
  const repo = getRepoById(db, row.id) as Repo;
  const dir = repoDir(dataDir, repo);
  try {
    await mkdir(dirname(dir), { recursive: true });
    const res = await git(["init", "--bare", "--quiet", "--template=", `--initial-branch=${branch}`, dir]);
    if (res.code !== 0) throw new Error(`git init failed: ${res.stderr.trim()}`);
    await ensurePreReceiveHook(dir);
  } catch (err) {
    db.query("DELETE FROM repos WHERE id = ?").run(repo.id);
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  return repo;
}

export interface RepoPatch {
  description?: string;
  visibility?: Visibility;
  default_branch?: string;
}

export async function updateRepo(db: Database, dataDir: string, repo: Repo, patch: RepoPatch): Promise<Repo> {
  const branch = patch.default_branch ?? repo.default_branch;
  if (branch !== repo.default_branch) {
    if (!isValidBranchName(branch)) throw new ServiceError("invalid", "default_branch is not a valid branch name");
    const res = await git(["symbolic-ref", "HEAD", `refs/heads/${branch}`], { cwd: repoDir(dataDir, repo) });
    if (res.code !== 0) throw new Error(`git symbolic-ref failed: ${res.stderr.trim()}`);
  }
  db.query("UPDATE repos SET description = ?, visibility = ?, default_branch = ? WHERE id = ?").run(
    patch.description ?? repo.description,
    patch.visibility ?? repo.visibility,
    branch,
    repo.id,
  );
  return getRepoById(db, repo.id) as Repo;
}

export async function deleteRepo(db: Database, dataDir: string, repo: Repo): Promise<void> {
  db.query("DELETE FROM repos WHERE id = ?").run(repo.id);
  await rm(repoDir(dataDir, repo), { recursive: true, force: true });
}

export function listCollaborators(db: Database, repoId: number): Collaborator[] {
  return db
    .query<Collaborator, [number]>(
      `SELECT u.username, c.user_id, c.permission, c.created_at FROM collaborators c
       JOIN users u ON u.id = c.user_id WHERE c.repo_id = ? ORDER BY u.username`,
    )
    .all(repoId);
}

export function setCollaborator(db: Database, repo: Repo, username: string, permission: Grant): Collaborator {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  if (repo.owner_user_id === user.id) throw new ServiceError("invalid", "the owner already has admin access");
  db.query(
    `INSERT INTO collaborators (repo_id, user_id, permission) VALUES (?, ?, ?)
     ON CONFLICT (repo_id, user_id) DO UPDATE SET permission = excluded.permission`,
  ).run(repo.id, user.id, permission);
  return listCollaborators(db, repo.id).find((c) => c.user_id === user.id) as Collaborator;
}

export function removeCollaborator(db: Database, repo: Repo, username: string): void {
  const user = getUserByUsername(db, username);
  const res = user ? db.query("DELETE FROM collaborators WHERE repo_id = ? AND user_id = ?").run(repo.id, user.id) : null;
  if (!res || res.changes === 0) throw new ServiceError("not_found", `${username} is not a collaborator`);
}
