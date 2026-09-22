import type { Database } from "bun:sqlite";
import type { Permission } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { permissionFor, type Repo } from "./repos.ts";

export interface StarredRepo {
  repo: Repo;
  permission: Permission;
  starred_at: string;
}

export function starCount(db: Database, repoId: number): number {
  return (db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM stars WHERE repo_id = ?").get(repoId) as { n: number }).n;
}

export function hasStar(db: Database, userId: string, repoId: number): boolean {
  return db.query("SELECT 1 FROM stars WHERE user_id = ? AND repo_id = ?").get(userId, repoId) !== null;
}

export function setStar(db: Database, userId: string, repo: Repo, on: boolean): void {
  const res = db.query(on ? "INSERT OR IGNORE INTO stars (user_id, repo_id) VALUES (?, ?)" : "DELETE FROM stars WHERE user_id = ? AND repo_id = ?").run(userId, repo.id);
  if (res.changes === 0) throw new ServiceError("not_found", on ? "already starred" : "not starred");
}

/** Repos this user starred, that they can still read. */
export function listStarred(db: Database, userId: string): StarredRepo[] {
  return db
    .query<Repo & { starred_at: string }, [string]>(
      `SELECT r.*, s.created_at AS starred_at, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
         CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
       FROM stars s JOIN repos r ON r.id = s.repo_id
       LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id
       WHERE s.user_id = ? ORDER BY s.created_at DESC`,
    )
    .all(userId)
    .map((row) => {
      const { starred_at, ...repo } = row;
      return { repo, permission: permissionFor(db, { id: userId }, repo), starred_at };
    })
    .filter((s) => s.permission !== "none");
}

/** Who starred a repo. Only readers may see it (the repo's own visibility guards it). */
export function stargazers(db: Database, repoId: number): { username: string; starred_at: string }[] {
  return db
    .query<{ username: string; displayUsername: string | null; starred_at: string }, [number]>(
      `SELECT u.username, u.displayUsername, s.created_at AS starred_at FROM stars s JOIN user u ON u.id = s.user_id WHERE s.repo_id = ? ORDER BY s.created_at DESC`,
    )
    .all(repoId)
    .map((r) => ({ username: r.displayUsername || r.username, starred_at: r.starred_at }));
}
