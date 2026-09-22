import type { Database } from "bun:sqlite";
import { atLeast, type Permission } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { events } from "./events.ts";
import { getMilestone, milestoneInternalId, milestoneRef, type Milestone } from "./milestones.ts";
import { permissionFor, type Repo } from "./repos.ts";
import { indexIssueRow, indexText, unindexText } from "./search-index.ts";
import { getUserByUsername, type User } from "./users.ts";

export const MAX_TITLE = 256;
export const MAX_BODY = 65536;

export interface UserRef {
  /** Empty for a ghost: the user was deleted, their words stayed. */
  id: string;
  username: string;
}

export interface Label {
  id: number;
  name: string;
  color: string;
  description: string;
  created_at: string;
}

export interface Issue {
  number: number;
  /** "issue" or "pull": issues and pull requests share one number sequence per repo. */
  kind: "issue" | "pull";
  title: string;
  body: string;
  state: "open" | "closed";
  user: UserRef;
  labels: Label[];
  assignees: UserRef[];
  milestone: Milestone | null;
  comments: number;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Comment {
  id: number;
  issue_number: number;
  body: string;
  user: UserRef;
  created_at: string;
  updated_at: string;
}

interface IssueRow {
  id: number;
  repo_id: number;
  number: number;
  kind: "issue" | "pull";
  title: string;
  body: string;
  state: "open" | "closed";
  author_id: string | null;
  closed_at: string | null;
  milestone_id: number | null;
  created_at: string;
  updated_at: string;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** Who is acting and what the permission module says they may do on the repo. */
export interface Actor {
  user: User;
  permission: Permission;
}

const canTriage = (actor: Actor): boolean => atLeast(actor.permission, "write");

function need(actor: Actor, level: Permission, what: string): void {
  if (!atLeast(actor.permission, level)) throw new ServiceError("forbidden", `${level} access required to ${what}`);
}

/** Next number in the repo's shared issue/pull sequence. Call inside the transaction that inserts the row. */
export function nextNumber(db: Database, repoId: number): number {
  const row = db
    .query<{ last_number: number }, [number]>(
      `INSERT INTO issue_counters (repo_id, last_number) VALUES (?, 1)
       ON CONFLICT (repo_id) DO UPDATE SET last_number = last_number + 1 RETURNING last_number`,
    )
    .get(repoId);
  return (row as { last_number: number }).last_number;
}

function checkTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new ServiceError("invalid", "title is required");
  if (t.length > MAX_TITLE) throw new ServiceError("invalid", `title must be at most ${MAX_TITLE} characters`);
  return t;
}

function checkBody(body: string): string {
  if (body.length > MAX_BODY) throw new ServiceError("invalid", `body must be at most ${MAX_BODY} characters`);
  return body;
}

// ---- labels ----

export function normalizeColor(color: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(color);
  if (!m) throw new ServiceError("invalid", "color must be a 6-digit hex value");
  return (m[1] as string).toLowerCase();
}

export function listLabels(db: Database, repo: Repo): Label[] {
  return db.query<Label, [number]>("SELECT id, name, color, description, created_at FROM labels WHERE repo_id = ? ORDER BY name").all(repo.id);
}

export function getLabel(db: Database, repo: Repo, name: string): Label | null {
  return db.query<Label, [number, string]>("SELECT id, name, color, description, created_at FROM labels WHERE repo_id = ? AND name = ?").get(repo.id, name);
}

function labelOrThrow(db: Database, repo: Repo, name: string): Label {
  const label = getLabel(db, repo, name);
  if (!label) throw new ServiceError("not_found", `label ${name} not found`);
  return label;
}

function checkLabelName(name: string): string {
  const n = name.trim();
  if (!n || n.length > 50 || n.includes(",")) throw new ServiceError("invalid", "label name must be 1-50 characters and contain no comma");
  return n;
}

export function createLabel(db: Database, repo: Repo, actor: Actor, input: { name: string; color?: string; description?: string }): Label {
  need(actor, "write", "manage labels");
  const name = checkLabelName(input.name);
  if (getLabel(db, repo, name)) throw new ServiceError("conflict", `label ${name} already exists`);
  const created = db
    .query<Label, [number, string, string, string]>(
      "INSERT INTO labels (repo_id, name, color, description) VALUES (?, ?, ?, ?) RETURNING id, name, color, description, created_at",
    )
    .get(repo.id, name, normalizeColor(input.color ?? "ededed"), input.description ?? "") as Label;
  indexText(db, { kind: "label", item_id: String(created.id), repo_id: repo.id, title: created.name, body: created.description });
  return created;
}

export function updateLabel(
  db: Database,
  repo: Repo,
  actor: Actor,
  name: string,
  input: { name?: string; color?: string; description?: string },
): Label {
  need(actor, "write", "manage labels");
  const label = labelOrThrow(db, repo, name);
  const newName = input.name === undefined ? label.name : checkLabelName(input.name);
  const clash = getLabel(db, repo, newName);
  if (clash && clash.id !== label.id) throw new ServiceError("conflict", `label ${newName} already exists`);
  const color = input.color === undefined ? label.color : normalizeColor(input.color);
  const updated = db
    .query<Label, [string, string, string, number]>(
      "UPDATE labels SET name = ?, color = ?, description = ? WHERE id = ? RETURNING id, name, color, description, created_at",
    )
    .get(newName, color, input.description ?? label.description, label.id) as Label;
  indexText(db, { kind: "label", item_id: String(updated.id), repo_id: repo.id, title: updated.name, body: updated.description });
  // Issues carrying the old name carry it in their indexed labels column.
  if (newName !== label.name) {
    for (const r of db.query<{ issue_id: number }, [number]>("SELECT issue_id FROM issue_labels WHERE label_id = ?").all(label.id)) indexIssueRow(db, r.issue_id);
  }
  return updated;
}

export function deleteLabel(db: Database, repo: Repo, actor: Actor, name: string): void {
  need(actor, "write", "manage labels");
  const label = labelOrThrow(db, repo, name);
  const affected = db.query<{ issue_id: number }, [number]>("SELECT issue_id FROM issue_labels WHERE label_id = ?").all(label.id);
  db.query("DELETE FROM labels WHERE id = ?").run(label.id); // the issue_labels links cascade
  unindexText(db, "label", String(label.id));
  for (const r of affected) indexIssueRow(db, r.issue_id);
}

// ---- issues ----

const GHOST: UserRef = { id: "", username: "ghost" };

/** A deleted user leaves their issues behind: no row means a ghost. */
function userRef(db: Database, id: string | null): UserRef {
  if (id === null) return GHOST;
  const row = db
    .query<{ id: string; username: string; displayUsername: string | null }, [string]>(
      "SELECT id, username, displayUsername FROM user WHERE id = ?",
    )
    .get(id);
  return row ? { id: row.id, username: row.displayUsername || row.username } : GHOST;
}

function toIssue(db: Database, row: IssueRow): Issue {
  return {
    number: row.number,
    kind: row.kind,
    title: row.title,
    body: row.body,
    state: row.state,
    user: userRef(db, row.author_id),
    labels: db
      .query<Label, [number]>(
        `SELECT l.id, l.name, l.color, l.description, l.created_at FROM labels l
         JOIN issue_labels il ON il.label_id = l.id WHERE il.issue_id = ? ORDER BY l.name`,
      )
      .all(row.id),
    assignees: db
      .query<{ id: string; username: string; displayUsername: string | null }, [number]>(
        `SELECT u.id, u.username, u.displayUsername FROM user u JOIN issue_assignees ia ON ia.user_id = u.id
         WHERE ia.issue_id = ? ORDER BY u.username`,
      )
      .all(row.id)
      .map((u) => ({ id: u.id, username: u.displayUsername || u.username })),
    milestone: milestoneRef(db, row.milestone_id),
    comments: (db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM comments WHERE issue_id = ?").get(row.id) as { n: number }).n,
    closed_at: row.closed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowFor(db: Database, repo: Repo, number: number): IssueRow {
  const row = db.query<IssueRow, [number, number]>("SELECT * FROM issues WHERE repo_id = ? AND number = ?").get(repo.id, number);
  if (!row) throw new ServiceError("not_found", `issue #${number} not found`);
  return row;
}

/** Any row in the shared sequence (issue or pull request) by number. */
export function getIssue(db: Database, repo: Repo, number: number): Issue {
  return toIssue(db, rowFor(db, repo, number));
}

function emitIssue(db: Database, repo: Repo, actor: Actor, row: IssueRow, action: string, extra: Record<string, unknown> = {}): void {
  // Pull requests get their own webhook event from the pull request service.
  if (row.kind !== "issue") return;
  events.emit({
    type: "issues",
    action,
    repo,
    sender: actor.user,
    payload: { action, issue: toIssue(db, rowFor(db, repo, row.number)), ...extra },
  });
}

function assigneesFor(db: Database, repo: Repo, usernames: string[]): User[] {
  return [...new Set(usernames.map((n) => n.toLowerCase()))].map((n) => {
    const user = getUserByUsername(db, n);
    if (!user) throw new ServiceError("invalid", `assignee ${n} not found`);
    if (permissionFor(db, user, repo) === "none") throw new ServiceError("invalid", `assignee ${user.username} does not have read access to this repository`);
    return user;
  });
}

/** Adds labels by name (idempotent). Returns the labels that were newly attached. */
function attachLabels(db: Database, repo: Repo, row: IssueRow, names: string[]): Label[] {
  const added: Label[] = [];
  for (const name of names) {
    const label = labelOrThrow(db, repo, name);
    const res = db.query("INSERT OR IGNORE INTO issue_labels (issue_id, label_id) VALUES (?, ?)").run(row.id, label.id);
    if (res.changes) added.push(label);
  }
  return added;
}

function attachAssignees(db: Database, row: IssueRow, users: User[]): User[] {
  const added: User[] = [];
  for (const user of users) {
    const res = db.query("INSERT OR IGNORE INTO issue_assignees (issue_id, user_id) VALUES (?, ?)").run(row.id, user.id);
    if (res.changes) added.push(user);
  }
  return added;
}

const touch = (db: Database, row: IssueRow): void => void db.query(`UPDATE issues SET updated_at = ${NOW} WHERE id = ?`).run(row.id);

export interface NewIssue {
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  milestone?: number;
}

/** Readers may open issues; setting labels, assignees or a milestone at creation is triage and needs write. */
export function createIssue(db: Database, repo: Repo, actor: Actor, input: NewIssue): Issue {
  need(actor, "read", "open an issue");
  const title = checkTitle(input.title);
  const body = checkBody(input.body ?? "");
  const labels = input.labels ?? [];
  const assignees = input.assignees ?? [];
  if ((labels.length || assignees.length || input.milestone !== undefined) && !canTriage(actor)) throw new ServiceError("forbidden", "write access required to set labels, assignees or milestone");
  const users = assigneesFor(db, repo, assignees);
  const milestone = input.milestone === undefined ? null : getMilestone(db, repo, input.milestone);
  if (input.milestone !== undefined && !milestone) throw new ServiceError("not_found", "Milestone not found");
  const row = db.transaction(() => {
    const created = db
      .query<IssueRow, [number, number, string, string, string, number | null]>(
        "INSERT INTO issues (repo_id, number, kind, title, body, author_id, milestone_id) VALUES (?, ?, 'issue', ?, ?, ?, ?) RETURNING *",
      )
      .get(repo.id, nextNumber(db, repo.id), title, body, actor.user.id, milestone ? milestoneInternalId(db, repo, input.milestone as number) : null) as IssueRow;
    attachLabels(db, repo, created, labels);
    attachAssignees(db, created, users);
    return created;
  })();
  emitIssue(db, repo, actor, row, "opened");
  indexIssueRow(db, row.id);
  return toIssue(db, row);
}

export interface IssueFilter {
  state?: "open" | "closed" | "all";
  /** Label names; an issue must carry all of them. */
  labels?: string[];
  /** A username, "none" for unassigned, or "*" for any assignee. */
  assignee?: string;
  creator?: string;
  /** Milestone number, "none" for issues without one, "*" for any. */
  milestone?: string;
  sort?: "created" | "updated" | "comments";
  direction?: "asc" | "desc";
}

/** Issues only: pull requests share the numbering but are listed by the pull request API. */
export function listIssues(db: Database, repo: Repo, filter: IssueFilter = {}): Issue[] {
  const where = ["i.repo_id = ?", "i.kind = 'issue'"];
  const args: (string | number)[] = [repo.id];
  const state = filter.state ?? "open";
  if (state !== "all") {
    where.push("i.state = ?");
    args.push(state);
  }
  for (const name of filter.labels ?? []) {
    where.push("EXISTS (SELECT 1 FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = i.id AND l.name = ?)");
    args.push(name);
  }
  if (filter.assignee === "none") where.push("NOT EXISTS (SELECT 1 FROM issue_assignees ia WHERE ia.issue_id = i.id)");
  else if (filter.assignee === "*") where.push("EXISTS (SELECT 1 FROM issue_assignees ia WHERE ia.issue_id = i.id)");
  else if (filter.assignee) {
    where.push("EXISTS (SELECT 1 FROM issue_assignees ia JOIN user u ON u.id = ia.user_id WHERE ia.issue_id = i.id AND u.username = ?)");
    args.push(filter.assignee);
  }
  if (filter.creator) {
    where.push("i.author_id IN (SELECT id FROM user WHERE username = ?)");
    args.push(filter.creator);
  }
  if (filter.milestone === "none") where.push("i.milestone_id IS NULL");
  else if (filter.milestone === "*") where.push("i.milestone_id IS NOT NULL");
  else if (filter.milestone) {
    where.push("i.milestone_id IN (SELECT id FROM milestones WHERE repo_id = ? AND number = ?)");
    args.push(repo.id, Number(filter.milestone));
  }
  const order = { created: "i.created_at", updated: "i.updated_at", comments: "(SELECT COUNT(*) FROM comments c WHERE c.issue_id = i.id)" }[filter.sort ?? "created"];
  const dir = filter.direction === "asc" ? "ASC" : "DESC";
  const rows = db.query<IssueRow, (string | number)[]>(`SELECT i.* FROM issues i WHERE ${where.join(" AND ")} ORDER BY ${order} ${dir}, i.number ${dir}`).all(...args);
  return rows.map((r) => toIssue(db, r));
}

export interface IssueUpdate {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  /** Replaces the label set. */
  labels?: string[];
  /** Replaces the assignee set. */
  assignees?: string[];
  /** Milestone number, or null to clear. Triage: needs write. */
  milestone?: number | null;
}

/** The author (or a writer) edits title, body and state; labels and assignees are triage and need write. */
export function updateIssue(db: Database, repo: Repo, actor: Actor, number: number, input: IssueUpdate): Issue {
  const row = rowFor(db, repo, number);
  const isAuthor = row.author_id === actor.user.id;
  need(actor, "read", "edit an issue");
  if (!isAuthor && !canTriage(actor)) throw new ServiceError("forbidden", "write access required to edit someone else's issue");
  if ((input.labels !== undefined || input.assignees !== undefined || input.milestone !== undefined) && !canTriage(actor)) {
    throw new ServiceError("forbidden", "write access required to set labels, assignees or milestone");
  }
  if (
    row.kind === "pull" &&
    input.state === "open" &&
    row.state === "closed" &&
    db.query<{ merged: number }, [number]>("SELECT merged FROM pulls WHERE issue_id = ?").get(row.id)?.merged
  ) {
    throw new ServiceError("conflict", "a merged pull request cannot be reopened");
  }
  const title = input.title === undefined ? row.title : checkTitle(input.title);
  const body = input.body === undefined ? row.body : checkBody(input.body);
  const newUsers = input.assignees === undefined ? null : assigneesFor(db, repo, input.assignees);
  const labelNames = input.labels === undefined ? null : input.labels.map((n) => labelOrThrow(db, repo, n));
  const milestone =
    input.milestone === undefined || input.milestone === null ? null : getMilestone(db, repo, input.milestone);
  if (input.milestone !== undefined && input.milestone !== null && !milestone) throw new ServiceError("not_found", "Milestone not found");

  const changes: { action: string; extra?: Record<string, unknown> }[] = [];
  db.transaction(() => {
    if (title !== row.title || body !== row.body) changes.push({ action: "edited" });
    if (input.state && input.state !== row.state) {
      db.query(`UPDATE issues SET state = ?, closed_at = ${input.state === "closed" ? NOW : "NULL"} WHERE id = ?`).run(input.state, row.id);
      changes.push({ action: input.state === "closed" ? "closed" : "reopened" });
    }
    db.query("UPDATE issues SET title = ?, body = ? WHERE id = ?").run(title, body, row.id);
    if (labelNames) {
      const keep = new Set(labelNames.map((l) => l.id));
      const current = db.query<{ label_id: number }, [number]>("SELECT label_id FROM issue_labels WHERE issue_id = ?").all(row.id);
      for (const { label_id } of current) {
        if (keep.has(label_id)) continue;
        db.query("DELETE FROM issue_labels WHERE issue_id = ? AND label_id = ?").run(row.id, label_id);
        const label = db.query<Label, [number]>("SELECT id, name, color, description, created_at FROM labels WHERE id = ?").get(label_id);
        changes.push({ action: "unlabeled", extra: { label } });
      }
      for (const label of attachLabels(db, repo, row, labelNames.map((l) => l.name))) changes.push({ action: "labeled", extra: { label } });
    }
    if (newUsers) {
      const keep = new Set(newUsers.map((u) => u.id));
      const current = db.query<{ user_id: string }, [number]>("SELECT user_id FROM issue_assignees WHERE issue_id = ?").all(row.id);
      for (const { user_id } of current) {
        if (keep.has(user_id)) continue;
        db.query("DELETE FROM issue_assignees WHERE issue_id = ? AND user_id = ?").run(row.id, user_id);
        changes.push({ action: "unassigned", extra: { assignee: userRef(db, user_id) } });
      }
      for (const user of attachAssignees(db, row, newUsers)) changes.push({ action: "assigned", extra: { assignee: { id: user.id, username: user.username } } });
    }
    if (input.milestone !== undefined) {
      const target = milestone === null ? null : milestoneInternalId(db, repo, input.milestone as number);
      if (target !== row.milestone_id) {
        db.query("UPDATE issues SET milestone_id = ? WHERE id = ?").run(target, row.id);
        changes.push({ action: milestone ? "milestoned" : "demilestoned", extra: { milestone } });
      }
    }
    if (changes.length) touch(db, row);
  })();
  for (const change of changes) emitIssue(db, repo, actor, row, change.action, change.extra);
  if (changes.length) indexIssueRow(db, row.id);
  return getIssue(db, repo, number);
}

export const closeIssue = (db: Database, repo: Repo, actor: Actor, number: number): Issue => updateIssue(db, repo, actor, number, { state: "closed" });
export const reopenIssue = (db: Database, repo: Repo, actor: Actor, number: number): Issue => updateIssue(db, repo, actor, number, { state: "open" });

export function addLabels(db: Database, repo: Repo, actor: Actor, number: number, names: string[]): Label[] {
  need(actor, "write", "label issues");
  const row = rowFor(db, repo, number);
  const added = db.transaction(() => {
    const list = attachLabels(db, repo, row, names);
    if (list.length) touch(db, row);
    return list;
  })();
  for (const label of added) emitIssue(db, repo, actor, row, "labeled", { label });
  return getIssue(db, repo, number).labels;
}

export function removeLabel(db: Database, repo: Repo, actor: Actor, number: number, name: string): Label[] {
  need(actor, "write", "label issues");
  const row = rowFor(db, repo, number);
  const label = labelOrThrow(db, repo, name);
  const res = db.query("DELETE FROM issue_labels WHERE issue_id = ? AND label_id = ?").run(row.id, label.id);
  if (res.changes) {
    touch(db, row);
    emitIssue(db, repo, actor, row, "unlabeled", { label });
  }
  return getIssue(db, repo, number).labels;
}

export function addAssignees(db: Database, repo: Repo, actor: Actor, number: number, usernames: string[]): Issue {
  need(actor, "write", "assign issues");
  const row = rowFor(db, repo, number);
  const users = assigneesFor(db, repo, usernames);
  const added = db.transaction(() => {
    const list = attachAssignees(db, row, users);
    if (list.length) touch(db, row);
    return list;
  })();
  for (const user of added) emitIssue(db, repo, actor, row, "assigned", { assignee: { id: user.id, username: user.username } });
  return getIssue(db, repo, number);
}

export function removeAssignees(db: Database, repo: Repo, actor: Actor, number: number, usernames: string[]): Issue {
  need(actor, "write", "assign issues");
  const row = rowFor(db, repo, number);
  const removed: UserRef[] = [];
  db.transaction(() => {
    for (const name of usernames) {
      const user = getUserByUsername(db, name);
      if (!user) continue;
      if (db.query("DELETE FROM issue_assignees WHERE issue_id = ? AND user_id = ?").run(row.id, user.id).changes) removed.push({ id: user.id, username: user.username });
    }
    if (removed.length) touch(db, row);
  })();
  for (const assignee of removed) emitIssue(db, repo, actor, row, "unassigned", { assignee });
  return getIssue(db, repo, number);
}

// ---- comments ----

interface CommentRow {
  id: number;
  issue_id: number;
  author_id: string | null;
  body: string;
  created_at: string;
  updated_at: string;
}

function toComment(db: Database, row: CommentRow, number: number): Comment {
  return { id: row.id, issue_number: number, body: row.body, user: userRef(db, row.author_id), created_at: row.created_at, updated_at: row.updated_at };
}

function commentRow(db: Database, issue: IssueRow, id: number): CommentRow {
  const row = db.query<CommentRow, [number, number]>("SELECT * FROM comments WHERE id = ? AND issue_id = ?").get(id, issue.id);
  if (!row) throw new ServiceError("not_found", `comment ${id} not found`);
  return row;
}

function checkComment(body: string): string {
  if (!body.trim()) throw new ServiceError("invalid", "body is required");
  return checkBody(body);
}

function emitComment(db: Database, repo: Repo, actor: Actor, issue: IssueRow, action: string, comment: Comment): void {
  events.emit({
    type: "issue_comment",
    action,
    repo,
    sender: actor.user,
    payload: { action, issue: toIssue(db, issue), comment },
  });
}

export function listComments(db: Database, repo: Repo, number: number): Comment[] {
  const issue = rowFor(db, repo, number);
  return db
    .query<CommentRow, [number]>("SELECT * FROM comments WHERE issue_id = ? ORDER BY id")
    .all(issue.id)
    .map((r) => toComment(db, r, number));
}

export function getComment(db: Database, repo: Repo, number: number, id: number): Comment {
  return toComment(db, commentRow(db, rowFor(db, repo, number), id), number);
}

/** Readers can comment. */
export function createComment(db: Database, repo: Repo, actor: Actor, number: number, body: string): Comment {
  need(actor, "read", "comment");
  const issue = rowFor(db, repo, number);
  const text = checkComment(body);
  const row = db
    .query<CommentRow, [number, string, string]>("INSERT INTO comments (issue_id, author_id, body) VALUES (?, ?, ?) RETURNING *")
    .get(issue.id, actor.user.id, text) as CommentRow;
  touch(db, issue);
  const comment = toComment(db, row, number);
  emitComment(db, repo, actor, issue, "created", comment);
  indexIssueRow(db, issue.id);
  return comment;
}

/** A comment's author or a writer may change it. */
export function updateComment(db: Database, repo: Repo, actor: Actor, number: number, id: number, body: string): Comment {
  const issue = rowFor(db, repo, number);
  const row = commentRow(db, issue, id);
  if (row.author_id !== actor.user.id && !canTriage(actor)) throw new ServiceError("forbidden", "write access required to edit someone else's comment");
  const text = checkComment(body);
  const updated = db
    .query<CommentRow, [string, number]>(`UPDATE comments SET body = ?, updated_at = ${NOW} WHERE id = ? RETURNING *`)
    .get(text, id) as CommentRow;
  const comment = toComment(db, updated, number);
  emitComment(db, repo, actor, issue, "edited", comment);
  indexIssueRow(db, issue.id);
  return comment;
}

export function deleteComment(db: Database, repo: Repo, actor: Actor, number: number, id: number): void {
  const issue = rowFor(db, repo, number);
  const row = commentRow(db, issue, id);
  if (row.author_id !== actor.user.id && !canTriage(actor)) throw new ServiceError("forbidden", "write access required to delete someone else's comment");
  const comment = toComment(db, row, number);
  db.query("DELETE FROM comments WHERE id = ?").run(id);
  emitComment(db, repo, actor, issue, "deleted", comment);
  indexIssueRow(db, issue.id);
}
