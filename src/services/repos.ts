import type { Database } from "bun:sqlite";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { git, isValidRepoName, repoPath } from "../git/exec.ts";
import { ensurePreReceiveHook } from "../git/hooks.ts";
import { repoPermission, type Grant, type Permission, type PermActor, type PermFacts, type Visibility } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import type { Owner } from "./orgs.ts";
import { getUserByUsername } from "./users.ts";
import { indexText, unindexRepo } from "./search-index.ts";
import { invalidateReadableCache } from "./search.ts";

export interface Repo {
  id: number;
  /** Canonical (stored) owner name. */
  owner: string;
  owner_type: "user" | "org";
  owner_user_id: string | null;
  owner_org_id: string | null;
  name: string;
  description: string;
  visibility: Visibility;
  default_branch: string;
  /** 1 when the repo is read-only (GitHub's archive). */
  archived: 0 | 1;
  /** Set when this repo is a fork. */
  forked_from_id: number | null;
  created_at: string;
}

export interface Collaborator {
  username: string;
  user_id: string;
  permission: Grant;
  created_at: string;
}

export const VISIBILITIES = ["private", "internal", "public"] as const;

// Owners live in Better Auth's tables: a user (display spelling) or an organization (its slug).
const REPO_SELECT = `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
    CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
  FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id`;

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
    .query<Repo, [string, string]>(`${REPO_SELECT} WHERE COALESCE(u.username, o.slug) = ? COLLATE NOCASE AND r.name = ?`)
    .get(owner, name);
}

export function getRepoById(db: Database, id: number): Repo | null {
  return db.query<Repo, [number]>(`${REPO_SELECT} WHERE r.id = ?`).get(id);
}

export function listReposByOwner(db: Database, owner: Owner): Repo[] {
  const col = owner.kind === "user" ? "r.owner_user_id" : "r.owner_org_id";
  return db.query<Repo, [string]>(`${REPO_SELECT} WHERE ${col} = ? ORDER BY r.name`).all(owner.id);
}

/** Repos the user owns, administers as an org owner, or reaches through a team or a collaborator grant. */
export function listReposForUser(db: Database, userId: string): Repo[] {
  return db
    .query<Repo, [string, string, string, string]>(
      `${REPO_SELECT} WHERE r.owner_user_id = ?
         OR r.owner_org_id IN (SELECT organizationId FROM member WHERE userId = ? AND role = 'owner')
         OR r.id IN (SELECT repo_id FROM collaborators WHERE user_id = ?)
         OR r.id IN (SELECT tr.repo_id FROM team_repos tr JOIN teamMember tm ON tm.teamId = tr.team_id WHERE tm.userId = ?)
       ORDER BY owner, r.name`,
    )
    .all(userId, userId, userId, userId);
}

/** Gathers the facts perm.ts needs for one actor and one repo. */
export function loadFacts(db: Database, actorId: string, repo: Repo): PermFacts {
  const role =
    repo.owner_org_id === null
      ? null
      : (db
          .query<{ role: string }, [string, string]>("SELECT role FROM member WHERE organizationId = ? AND userId = ?")
          .get(repo.owner_org_id, actorId)?.role ?? null);
  const orgRole = role === null ? null : role === "owner" ? ("owner" as const) : ("member" as const);
  const teamGrants = db
    .query<{ permission: Grant }, [number, string]>(
      `SELECT tr.permission FROM team_repos tr JOIN teamMember tm ON tm.teamId = tr.team_id
       WHERE tr.repo_id = ? AND tm.userId = ?`,
    )
    .all(repo.id, actorId)
    .map((r) => r.permission);
  const collaborator =
    db.query<{ permission: Grant }, [number, string]>("SELECT permission FROM collaborators WHERE repo_id = ? AND user_id = ?").get(repo.id, actorId)
      ?.permission ?? null;
  return { orgRole, teamGrants, collaborator };
}

/** The actor's permission on the repo (actor null = anonymous). Every route and git endpoint goes through this. */
export function permissionFor(db: Database, actor: PermActor | null, repo: Repo, ignoreArchived = false): Permission {
  const facts = actor ? loadFacts(db, actor.id, repo) : undefined;
  const base = repoPermission(actor, { visibility: repo.visibility, ownerUserId: repo.owner_user_id, ownerOrgId: repo.owner_org_id }, facts);
  // An archived repo is read-only for everyone: write and admin collapse to read. Admin-only escapes
  // (un-archiving, deleting) recompute with `ignoreArchived`.
  if (repo.archived === 1 && !ignoreArchived) return base === "none" ? "none" : "read";
  return base;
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
  const [userId, orgId]: [string | null, string | null] = owner.kind === "user" ? [owner.id, null] : [null, owner.id];
  const clash = db
    .query("SELECT 1 FROM repos WHERE name = ? AND (owner_user_id IS ? AND owner_org_id IS ?)")
    .get(input.name, userId, orgId);
  if (clash) throw new ServiceError("conflict", `${owner.name}/${input.name} already exists`);

  const row = db
    .query<{ id: number }, [string | null, string | null, string, string, string, string]>(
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
  indexText(db, { kind: "repo", item_id: String(repo.id), repo_id: repo.id, title: repo.name, body: repo.description, updated_at: repo.created_at });
  invalidateReadableCache();
  return repo;
}

export interface RepoPatch {
  name?: string;
  description?: string;
  visibility?: Visibility;
  default_branch?: string;
  archived?: boolean;
  /** Replaces the topic list. */
  topics?: string[];
}

/** A topic: lowercase letters, digits and hyphens, the GitHub rules. */
export function checkTopic(topic: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(topic)) throw new ServiceError("invalid", `invalid topic "${topic}": lowercase letters, digits and hyphens, at most 50 characters`);
  return topic;
}

export function repoTopics(db: Database, repoId: number): string[] {
  return db.query<{ topic: string }, [number]>("SELECT topic FROM repo_topics WHERE repo_id = ? ORDER BY topic").all(repoId).map((r) => r.topic);
}

export function setRepoTopics(db: Database, repoId: number, topics: string[]): string[] {
  const unique = [...new Set(topics.map((t) => checkTopic(t.trim().toLowerCase())))];
  if (unique.length > 20) throw new ServiceError("invalid", "at most 20 topics");
  db.transaction(() => {
    db.query("DELETE FROM repo_topics WHERE repo_id = ?").run(repoId);
    for (const topic of unique) db.query("INSERT OR IGNORE INTO repo_topics (repo_id, topic) VALUES (?, ?)").run(repoId, topic);
  })();
  return repoTopics(db, repoId);
}

/** Moves the bare repo on disk, creating the new owner's directory and cleaning up the old one when it empties. */
async function moveRepoDir(dataDir: string, from: Pick<Repo, "owner" | "name">, to: Pick<Repo, "owner" | "name">): Promise<void> {
  const fromDir = repoPath(dataDir, from.owner, from.name);
  const toDir = repoPath(dataDir, to.owner, to.name);
  if (fromDir === toDir) return;
  await mkdir(dirname(toDir), { recursive: true });
  await rename(fromDir, toDir);
  await rm(dirname(fromDir), { recursive: false, force: true }).catch(() => {});
}

export async function updateRepo(db: Database, dataDir: string, repo: Repo, patch: RepoPatch): Promise<Repo> {
  if (patch.name !== undefined && patch.name !== repo.name) {
    if (!isValidRepoName(patch.name)) {
      throw new ServiceError("invalid", "repo name must be 1-100 characters: letters, digits, '.', '-' and '_', and not end in .git");
    }
    const clash = db
      .query("SELECT 1 FROM repos WHERE name = ? COLLATE NOCASE AND id <> ? AND (owner_user_id IS ? AND owner_org_id IS ?)")
      .get(patch.name, repo.id, repo.owner_user_id, repo.owner_org_id);
    if (clash) throw new ServiceError("conflict", `${repo.owner}/${patch.name} already exists`);
    await moveRepoDir(dataDir, repo, { owner: repo.owner, name: patch.name });
    db.query("UPDATE repos SET name = ? WHERE id = ?").run(patch.name, repo.id);
    repo = getRepoById(db, repo.id) as Repo;
  }
  const branch = patch.default_branch ?? repo.default_branch;
  if (branch !== repo.default_branch) {
    if (!isValidBranchName(branch)) throw new ServiceError("invalid", "default_branch is not a valid branch name");
    const res = await git(["symbolic-ref", "HEAD", `refs/heads/${branch}`], { cwd: repoDir(dataDir, repo) });
    if (res.code !== 0) throw new Error(`git symbolic-ref failed: ${res.stderr.trim()}`);
  }
  db.query("UPDATE repos SET description = ?, visibility = ?, default_branch = ?, archived = ? WHERE id = ?").run(
    patch.description ?? repo.description,
    patch.visibility ?? repo.visibility,
    branch,
    patch.archived === undefined ? repo.archived : patch.archived ? 1 : 0,
    repo.id,
  );
  if (patch.topics !== undefined) setRepoTopics(db, repo.id, patch.topics);
  const updated = getRepoById(db, repo.id) as Repo;
  indexText(db, {
    kind: "repo",
    item_id: String(updated.id),
    repo_id: updated.id,
    title: updated.name,
    body: `${updated.description} ${repoTopics(db, updated.id).join(" ")}`.trim(),
    updated_at: updated.created_at,
  });
  invalidateReadableCache();
  return updated;
}

/**
 * Hands the repo to another user or org: the row, the directory and the team grants follow.
 * Grants from the old org's teams are dropped (those teams no longer have anything to do with it); collaborators stay.
 */
export async function transferRepo(db: Database, dataDir: string, repo: Repo, to: Owner): Promise<Repo> {
  if ((to.kind === "user" && to.id === repo.owner_user_id) || (to.kind === "org" && to.id === repo.owner_org_id)) return repo;
  const [userId, orgId]: [string | null, string | null] = to.kind === "user" ? [to.id, null] : [null, to.id];
  const clash = db
    .query("SELECT 1 FROM repos WHERE name = ? COLLATE NOCASE AND (owner_user_id IS ? AND owner_org_id IS ?)")
    .get(repo.name, userId, orgId);
  if (clash) throw new ServiceError("conflict", `${to.name}/${repo.name} already exists`);
  await moveRepoDir(dataDir, repo, { owner: to.name, name: repo.name });
  db.transaction(() => {
    db.query("DELETE FROM team_repos WHERE repo_id = ?").run(repo.id);
    db.query("UPDATE repos SET owner_user_id = ?, owner_org_id = ? WHERE id = ?").run(userId, orgId, repo.id);
  })();
  return getRepoById(db, repo.id) as Repo;
}

export async function deleteRepo(db: Database, dataDir: string, repo: Repo): Promise<void> {
  db.query("DELETE FROM repos WHERE id = ?").run(repo.id);
  await rm(repoDir(dataDir, repo), { recursive: true, force: true });
  unindexRepo(db, repo.id);
  invalidateReadableCache();
}

// ---- forks ----

export function forksCount(db: Database, repoId: number): number {
  return (db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM repos WHERE forked_from_id = ?").get(repoId) as { n: number }).n;
}

export function listForks(db: Database, repo: Repo): Repo[] {
  return db
    .query<Repo, [number]>(
      `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
         CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
       FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id
       WHERE r.forked_from_id = ? ORDER BY r.id DESC`,
    )
    .all(repo.id);
}

/**
 * Forks the repo into `owner`'s namespace: a bare clone (branches and tags follow), a repos row with
 * `forked_from_id`, and the pre-receive hook. The clone's origin remote is removed — a fork's refs
 * are its own now; syncing with upstream is what mirrors are for.
 */
export async function createFork(db: Database, dataDir: string, source: Repo, owner: Owner): Promise<Repo> {
  const [userId, orgId]: [string | null, string | null] = owner.kind === "user" ? [owner.id, null] : [null, owner.id];
  const clash = db.query("SELECT 1 FROM repos WHERE name = ? AND (owner_user_id IS ? AND owner_org_id IS ?)").get(source.name, userId, orgId);
  if (clash) throw new ServiceError("conflict", `${owner.name}/${source.name} already exists`);

  const row = db
    .query<{ id: number }, [string | null, string | null, string, string, string, string, number]>(
      "INSERT INTO repos (owner_user_id, owner_org_id, name, description, visibility, default_branch, forked_from_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .get(userId, orgId, source.name, source.description, source.visibility, source.default_branch, source.id) as { id: number };
  const fork = getRepoById(db, row.id) as Repo;
  const from = repoDir(dataDir, source);
  const to = repoDir(dataDir, fork);
  try {
    await mkdir(dirname(to), { recursive: true });
    const res = await git(["clone", "--bare", "--quiet", "--template=", from, to]);
    if (res.code !== 0) throw new Error(`git clone failed: ${res.stderr.trim()}`);
    await git(["remote", "remove", "origin"], { cwd: to }).catch(() => undefined);
    await ensurePreReceiveHook(to);
  } catch (err) {
    db.query("DELETE FROM repos WHERE id = ?").run(fork.id);
    await rm(to, { recursive: true, force: true });
    throw err;
  }
  indexText(db, { kind: "repo", item_id: String(fork.id), repo_id: fork.id, title: fork.name, body: fork.description, updated_at: fork.created_at });
  invalidateReadableCache();
  return fork;
}

export function listCollaborators(db: Database, repoId: number): Collaborator[] {
  return db
    .query<{ username: string; displayUsername: string | null; user_id: string; permission: Grant; created_at: string }, [number]>(
      `SELECT u.username, u.displayUsername, c.user_id, c.permission, c.created_at FROM collaborators c
       JOIN user u ON u.id = c.user_id WHERE c.repo_id = ? ORDER BY u.username`,
    )
    .all(repoId)
    .map((r) => ({ username: r.displayUsername || r.username, user_id: r.user_id, permission: r.permission, created_at: r.created_at }));
}

export function setCollaborator(db: Database, repo: Repo, username: string, permission: Grant): Collaborator {
  const user = getUserByUsername(db, username);
  if (!user) throw new ServiceError("not_found", `user ${username} not found`);
  if (repo.owner_user_id === user.id) throw new ServiceError("invalid", "the owner already has admin access");
  db.query(
    `INSERT INTO collaborators (repo_id, user_id, permission) VALUES (?, ?, ?)
     ON CONFLICT (repo_id, user_id) DO UPDATE SET permission = excluded.permission`,
  ).run(repo.id, user.id, permission);
  invalidateReadableCache();
  return listCollaborators(db, repo.id).find((c) => c.user_id === user.id) as Collaborator;
}

export function removeCollaborator(db: Database, repo: Repo, username: string): void {
  const user = getUserByUsername(db, username);
  const res = user ? db.query("DELETE FROM collaborators WHERE repo_id = ? AND user_id = ?").run(repo.id, user.id) : null;
  if (!res || res.changes === 0) throw new ServiceError("not_found", `${username} is not a collaborator`);
  invalidateReadableCache();
}
