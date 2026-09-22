import type { Database } from "bun:sqlite";
import { ServiceError } from "./errors.ts";
import { indexIssueRow, indexText, unindexText } from "./search-index.ts";
import type { Repo } from "./repos.ts";

export interface Milestone {
  number: number;
  title: string;
  description: string;
  due_on: string | null;
  state: "open" | "closed";
  open_issues: number;
  closed_issues: number;
  created_at: string;
  closed_at: string | null;
  creator: string | null;
}

interface MilestoneRow {
  id: number;
  repo_id: number;
  number: number;
  title: string;
  description: string;
  due_on: string | null;
  state: "open" | "closed";
  creator_id: string | null;
  closed_at: string | null;
  created_at: string;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function toMilestone(db: Database, row: MilestoneRow): Milestone {
  const counts = db
    .query<{ open: number; closed: number }, [number]>(
      `SELECT COALESCE(SUM(state = 'open'), 0) AS open, COALESCE(SUM(state = 'closed'), 0) AS closed FROM issues WHERE milestone_id = ?`,
    )
    .get(row.id) ?? { open: 0, closed: 0 };
  const creator = row.creator_id
    ? (db.query<{ username: string }, [string]>("SELECT username FROM user WHERE id = ?").get(row.creator_id)?.username ?? null)
    : null;
  return {
    number: row.number,
    title: row.title,
    description: row.description,
    due_on: row.due_on,
    state: row.state,
    open_issues: counts.open,
    closed_issues: counts.closed,
    created_at: row.created_at,
    closed_at: row.closed_at,
    creator,
  };
}

function rowFor(db: Database, repo: Repo, number: number): MilestoneRow {
  const row = db.query<MilestoneRow, [number, number]>("SELECT * FROM milestones WHERE repo_id = ? AND number = ?").get(repo.id, number);
  if (!row) throw new ServiceError("not_found", "Milestone not found");
  return row;
}

/** The milestone as the issues API returns it, nested on an issue. */
export function milestoneRef(db: Database, id: number | null): Milestone | null {
  if (id === null) return null;
  const row = db.query<MilestoneRow, [number]>("SELECT * FROM milestones WHERE id = ?").get(id);
  return row ? toMilestone(db, row) : null;
}

export interface NewMilestone {
  title: string;
  description?: string;
  /** ISO date (`2026-09-30`) or full timestamp; stored as given. */
  due_on?: string | null;
}

function checkTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new ServiceError("invalid", "title is required");
  if (t.length > 256) throw new ServiceError("invalid", "title must be at most 256 characters");
  return t;
}

function checkDue(due: string | undefined | null): string | null {
  if (due === undefined || due === null || due === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(due)) throw new ServiceError("invalid", "due_on must be a date (YYYY-MM-DD)");
  return due;
}

export function listMilestones(db: Database, repo: Repo, state: "open" | "closed" | "all" = "open"): Milestone[] {
  const where = state === "all" ? "" : " AND state = ?";
  const args: (number | string)[] = state === "all" ? [repo.id] : [repo.id, state];
  return db
    .query<MilestoneRow, (number | string)[]>(`SELECT * FROM milestones WHERE repo_id = ?${where} ORDER BY CASE state WHEN 'open' THEN 0 ELSE 1 END, due_on IS NULL, due_on, number`)
    .all(...args)
    .map((r) => toMilestone(db, r));
}

export function getMilestone(db: Database, repo: Repo, number: number): Milestone | null {
  const row = db.query<MilestoneRow, [number, number]>("SELECT * FROM milestones WHERE repo_id = ? AND number = ?").get(repo.id, number);
  return row ? toMilestone(db, row) : null;
}

/** The milestone's row id, for callers that need to link issues. */
export function milestoneInternalId(db: Database, repo: Repo, number: number): number | null {
  return (db.query<{ id: number }, [number, number]>("SELECT id FROM milestones WHERE repo_id = ? AND number = ?").get(repo.id, number) ?? null)?.id ?? null;
}

export function createMilestone(db: Database, repo: Repo, actor: { user: { id: string } }, input: NewMilestone): Milestone {
  const row = db.transaction(() => {
    const n = (db.query<{ last: number }, [number]>("SELECT COALESCE(MAX(number), 0) + 1 AS last FROM milestones WHERE repo_id = ?").get(repo.id) ?? { last: 1 }).last;
    return db
      .query<MilestoneRow, [number, number, string, string, string | null, string]>(
        `INSERT INTO milestones (repo_id, number, title, description, due_on, creator_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(repo.id, n, checkTitle(input.title), input.description ?? "", checkDue(input.due_on), actor.user.id) as MilestoneRow;
  })();
  indexText(db, { kind: "milestone", item_id: String(row.id), repo_id: repo.id, title: row.title, body: row.description, number: row.number, state: row.state });
  return toMilestone(db, row);
}

export interface MilestoneUpdate {
  title?: string;
  description?: string;
  due_on?: string | null;
  state?: "open" | "closed";
}

export function updateMilestone(db: Database, repo: Repo, number: number, input: MilestoneUpdate): Milestone {
  const row = rowFor(db, repo, number);
  const title = input.title === undefined ? row.title : checkTitle(input.title);
  const description = input.description ?? row.description;
  const due = input.due_on === undefined ? row.due_on : checkDue(input.due_on);
  const state = input.state ?? row.state;
  db.query(`UPDATE milestones SET title = ?, description = ?, due_on = ?, state = ?, closed_at = ${state === "closed" ? (row.closed_at ?? NOW) : "NULL"} WHERE id = ?`).run(
    title,
    description,
    due,
    state,
    row.id,
  );
  indexText(db, { kind: "milestone", item_id: String(row.id), repo_id: repo.id, title, body: description, number: row.number, state });
  return getMilestone(db, repo, number) as Milestone;
}

/** GitHub's DELETE really deletes; issues fall back to no milestone (ON DELETE SET NULL). */
export function deleteMilestone(db: Database, repo: Repo, number: number): void {
  const row = rowFor(db, repo, number);
  const affected = db.query<{ id: number }, [number]>("SELECT id FROM issues WHERE milestone_id = ?").all(row.id);
  db.query("DELETE FROM milestones WHERE id = ?").run(row.id);
  unindexText(db, "milestone", String(row.id));
  for (const r of affected) indexIssueRow(db, r.id);
}
