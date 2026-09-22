import type { Database } from "bun:sqlite";
import { ServiceError } from "./errors.ts";
import type { Repo } from "./repos.ts";
import type { User } from "./users.ts";

/** GitHub's commit status API: any CI can POST a state per (sha, context); readers get the latest per context combined. */

export type StatusState = "error" | "failure" | "pending" | "success";

export interface CommitStatus {
  id: number;
  sha: string;
  context: string;
  state: StatusState;
  description: string;
  target_url: string;
  creator: string | null;
  created_at: string;
}

export interface CombinedStatus {
  sha: string;
  state: StatusState;
  statuses: CommitStatus[];
}

interface StatusRow {
  id: number;
  repo_id: number;
  sha: string;
  context: string;
  state: StatusState;
  description: string;
  target_url: string;
  creator_id: string | null;
  created_at: string;
}

// Combined state is the worst of the latest status per context (GitHub's rule).
const RANK: Record<StatusState, number> = { success: 0, pending: 1, error: 2, failure: 3 };

function toStatus(db: Database, row: StatusRow): CommitStatus {
  const creator = row.creator_id ? (db.query<{ username: string }, [string]>("SELECT COALESCE(displayUsername, username) AS username FROM user WHERE id = ?").get(row.creator_id)?.username ?? null) : null;
  return { id: row.id, sha: row.sha, context: row.context, state: row.state, description: row.description, target_url: row.target_url, creator, created_at: row.created_at };
}

export function createStatus(
  db: Database,
  repo: Repo,
  sha: string,
  creator: User,
  input: { state: StatusState; context?: string; description?: string; target_url?: string },
): CommitStatus {
  if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new ServiceError("invalid", "sha is not a commit id");
  const context = (input.context ?? "default").slice(0, 255);
  const row = db
    .query<StatusRow, [number, string, string, string, string, string, string]>(
      "INSERT INTO commit_statuses (repo_id, sha, context, state, description, target_url, creator_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .get(repo.id, sha.toLowerCase(), context, input.state, (input.description ?? "").slice(0, 1000), (input.target_url ?? "").slice(0, 2000), creator.id) as StatusRow;
  return toStatus(db, row);
}

export function listStatuses(db: Database, repo: Repo, sha: string): CommitStatus[] {
  return db
    .query<StatusRow, [number, string]>("SELECT * FROM commit_statuses WHERE repo_id = ? AND sha = ? ORDER BY id DESC")
    .all(repo.id, sha.toLowerCase())
    .map((r) => toStatus(db, r));
}

/** The latest status per context, worst-first combined. */
export function combinedStatus(db: Database, repo: Repo, sha: string): CombinedStatus | null {
  const latest = new Map<string, StatusRow>();
  for (const row of db.query<StatusRow, [number, string]>("SELECT * FROM commit_statuses WHERE repo_id = ? AND sha = ? ORDER BY id").all(repo.id, sha.toLowerCase())) {
    latest.set(row.context, row);
  }
  if (latest.size === 0) return null;
  const statuses = [...latest.values()].map((r) => toStatus(db, r));
  const state = statuses.reduce<StatusState>((worst, s) => (RANK[s.state] > RANK[worst] ? s.state : worst), "success");
  return { sha: sha.toLowerCase(), state, statuses };
}
