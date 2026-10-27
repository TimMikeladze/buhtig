import type { Database } from "bun:sqlite";
import { atLeast, type Permission } from "../perm.ts";
import { ServiceError } from "./errors.ts";
import { getRepoById, permissionFor, type Repo } from "./repos.ts";
import { indexText, unindexText } from "./search-index.ts";
import type { User } from "./users.ts";

export type FieldType = "status" | "text" | "number" | "date" | "single_select" | "iteration";
export type ViewLayout = "board" | "table";

export interface ProjectFieldOption {
  id: number;
  name: string;
  color: string;
  position: number;
  /** Iterations only. */
  start_date: string | null;
  duration_days: number | null;
}

export interface ProjectField {
  id: number;
  name: string;
  type: FieldType;
  options: ProjectFieldOption[];
}

export interface ProjectView {
  id: number;
  name: string;
  layout: ViewLayout;
  /** Field the board groups by (a select/status field), null for "no grouping". */
  group_by: number | null;
  /** Field ids the table shows, in order. */
  visible_fields: number[];
  position: number;
}

/** The issue an item points at, flattened for the client. Draft items have `issue: null`. */
export interface ProjectItemIssue {
  repo: string;
  number: number;
  kind: "issue" | "pull";
  title: string;
  state: "open" | "closed";
}

export interface ProjectItem {
  id: number;
  archived: boolean;
  issue: ProjectItemIssue | null;
  title: string;
  body: string;
  /** field id -> value. Select-ish fields carry the option id; the rest a plain value. */
  values: Record<number, { option_id?: number; text?: string; number?: number; date?: string } | null>;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: number;
  owner: string;
  owner_type: "user" | "org" | "repo";
  /** `owner/name` when owner_type is repo, else the owner name. */
  repo: string | null;
  title: string;
  short_description: string;
  readme: string;
  state: "open" | "closed";
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  creator: string | null;
}

export interface ProjectDetail extends Project {
  fields: ProjectField[];
  views: ProjectView[];
  items: ProjectItem[];
}

interface ProjectRow {
  id: number;
  owner_user_id: string | null;
  owner_org_id: string | null;
  repo_id: number | null;
  title: string;
  short_description: string;
  readme: string;
  state: "open" | "closed";
  creator_id: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface FieldRow {
  id: number;
  project_id: number;
  name: string;
  type: FieldType;
}

interface OptionRow extends ProjectFieldOption {
  field_id: number;
}

interface ItemRow {
  id: number;
  project_id: number;
  issue_id: number | null;
  draft_title: string;
  draft_body: string;
  archived: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// ---- permission ----

/** Who may see and edit a project: user project = owner; org project = members (owners admin); repo project = repo permission. */
export function projectPermission(db: Database, user: User | null, projectId: number): { project: ProjectRow; permission: Permission } | null {
  const project = db.query<ProjectRow, [number]>("SELECT * FROM projects WHERE id = ?").get(projectId);
  if (!project) return null;
  if (project.owner_user_id !== null) return { project, permission: user && user.id === project.owner_user_id ? "admin" : "none" };
  if (project.owner_org_id !== null) {
    if (!user) return { project, permission: "none" };
    const role = db.query<{ role: string }, [string, string]>("SELECT role FROM member WHERE organizationId = ? AND userId = ?").get(project.owner_org_id, user.id)?.role;
    return { project, permission: role === "owner" ? "admin" : role === "member" ? "write" : "none" };
  }
  const repo = getRepoById(db, project.repo_id as number);
  if (!repo) return null;
  return { project, permission: permissionFor(db, user, repo) };
}

export function needProject(db: Database, user: User | null, projectId: number, need: Permission): { project: ProjectRow; permission: Permission } {
  const found = projectPermission(db, user, projectId);
  // A project you cannot read does not exist, as far as you can tell.
  if (!found || !atLeast(found.permission, "read")) throw new ServiceError("not_found", "Project not found");
  if (!atLeast(found.permission, need)) throw new ServiceError("forbidden", `${need} access required`);
  return found;
}

// ---- mapping ----

function toProject(db: Database, row: ProjectRow): Project {
  let owner = "";
  let ownerType: Project["owner_type"] = "user";
  let repo: string | null = null;
  if (row.repo_id !== null) {
    const r = getRepoById(db, row.repo_id);
    owner = r ? r.owner : "?";
    ownerType = "repo";
    repo = r ? `${r.owner}/${r.name}` : null;
  } else if (row.owner_org_id !== null) {
    owner = db.query<{ slug: string }, [string]>("SELECT slug FROM organization WHERE id = ?").get(row.owner_org_id)?.slug ?? "?";
    ownerType = "org";
  } else {
    owner = db.query<{ name: string }, [string]>("SELECT COALESCE(displayUsername, username) AS name FROM user WHERE id = ?").get(row.owner_user_id as string)?.name || "?";
  }
  const creator = row.creator_id ? (db.query<{ username: string }, [string]>("SELECT displayUsername AS username FROM user WHERE id = ?").get(row.creator_id)?.username ?? null) : null;
  return {
    id: row.id,
    owner,
    owner_type: ownerType,
    repo,
    title: row.title,
    short_description: row.short_description,
    readme: row.readme,
    state: row.state,
    created_at: row.created_at,
    updated_at: row.updated_at,
    closed_at: row.closed_at,
    creator,
  };
}

function fieldsOf(db: Database, projectId: number): ProjectField[] {
  return db
    .query<FieldRow, [number]>("SELECT * FROM project_fields WHERE project_id = ? ORDER BY id")
    .all(projectId)
    .map((f) => ({
      id: f.id,
      name: f.name,
      type: f.type,
      options: db
        .query<OptionRow, [number]>("SELECT * FROM project_field_options WHERE field_id = ? ORDER BY position, id")
        .all(f.id)
        .map((o) => ({ id: o.id, name: o.name, color: o.color, position: o.position, start_date: o.start_date, duration_days: o.duration_days })),
    }));
}

function viewsOf(db: Database, projectId: number): ProjectView[] {
  return db
    .query<Omit<ProjectView, "visible_fields"> & { visible_fields: string }, [number]>("SELECT * FROM project_views WHERE project_id = ? ORDER BY position, id")
    .all(projectId)
    .map((v) => {
      let visible: number[] = [];
      try {
        visible = JSON.parse(v.visible_fields) as number[];
      } catch {
        visible = [];
      }
      return { id: v.id, name: v.name, layout: v.layout, group_by: v.group_by, visible_fields: visible, position: v.position };
    });
}

function readableIssue(db: Database, viewer: User | null, issueId: number): ProjectItemIssue | null {
  const found = db
    .query<{ repo_id: number; number: number; kind: "issue" | "pull"; title: string; state: "open" | "closed" }, [number]>(
      "SELECT repo_id, number, kind, title, state FROM issues WHERE id = ?",
    )
    .get(issueId);
  if (!found) return null;
  const repo = getRepoById(db, found.repo_id);
  if (!repo || !atLeast(permissionFor(db, viewer, repo), "read")) return null;
  return { repo: `${repo.owner}/${repo.name}`, number: found.number, kind: found.kind, title: found.title, state: found.state };
}

function itemsOf(db: Database, projectId: number, viewer: User | null): ProjectItem[] {
  return db
    .query<ItemRow, [number]>("SELECT * FROM project_items WHERE project_id = ? ORDER BY id DESC")
    .all(projectId)
    .flatMap((row) => {
      const issue = row.issue_id === null ? null : readableIssue(db, viewer, row.issue_id);
      if (row.issue_id !== null && issue === null) return [];
      const values: ProjectItem["values"] = {};
      for (const v of db.query<{ field_id: number; option_id: number | null; value_text: string | null; value_number: number | null; value_date: string | null }, [number]>(
        "SELECT field_id, option_id, value_text, value_number, value_date FROM project_field_values WHERE item_id = ?",
      ).all(row.id)) {
        values[v.field_id] =
          v.option_id !== null
            ? { option_id: v.option_id }
            : v.value_text !== null
              ? { text: v.value_text }
              : v.value_number !== null
                ? { number: v.value_number }
                : v.value_date !== null
                  ? { date: v.value_date }
                  : null;
      }
      return [{
        id: row.id,
        archived: row.archived === 1,
        issue,
        title: issue ? issue.title : row.draft_title,
        body: row.draft_body,
        values,
        created_at: row.created_at,
        updated_at: row.updated_at,
      }];
    });
}

export function getProject(db: Database, id: number, viewer: User | null): ProjectDetail | null {
  const row = db.query<ProjectRow, [number]>("SELECT * FROM projects WHERE id = ?").get(id);
  if (!row) return null;
  return { ...toProject(db, row), fields: fieldsOf(db, id), views: viewsOf(db, id), items: itemsOf(db, id, viewer) };
}

// ---- create / update / delete ----

export type ProjectScope = { kind: "user"; id: string } | { kind: "org"; id: string } | { kind: "repo"; id: number };

export interface NewProject {
  title: string;
  short_description?: string;
}

function checkTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new ServiceError("invalid", "title is required");
  if (t.length > 128) throw new ServiceError("invalid", "title must be at most 128 characters");
  return t;
}

/** Creates the project with GitHub's defaults: a Status field (Todo / In Progress / Done), Board and Table views. */
export function createProject(db: Database, scope: ProjectScope, creator: User, input: NewProject): ProjectDetail {
  const title = checkTitle(input.title);
  const id = db.transaction(() => {
    const res = db
      .query(
        `INSERT INTO projects (owner_user_id, owner_org_id, repo_id, title, short_description, creator_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(scope.kind === "user" ? scope.id : null, scope.kind === "org" ? scope.id : null, scope.kind === "repo" ? scope.id : null, title, input.short_description ?? "", creator.id);
    const projectId = Number(res.lastInsertRowid);
    const field = db.query("INSERT INTO project_fields (project_id, name, type) VALUES (?, ?, 'status') RETURNING *").get(projectId, "Status") as FieldRow;
    const defaults: [string, string][] = [["Todo", "5969e7"], ["In Progress", "fbca04"], ["Done", "0e8a16"]];
    defaults.forEach(([name, color], i) => void db.query("INSERT INTO project_field_options (field_id, name, color, position) VALUES (?, ?, ?, ?)").run(field.id, name, color, i));
    db.query("INSERT INTO project_views (project_id, name, layout, group_by, visible_fields, position) VALUES (?, 'Board', 'board', ?, '[]', 0)").run(projectId, field.id);
    db.query("INSERT INTO project_views (project_id, name, layout, group_by, visible_fields, position) VALUES (?, 'Table', 'table', NULL, '[]', 1)").run(projectId);
    return projectId;
  })();
  const repoId = db.query<{ repo_id: number | null }, [number]>("SELECT repo_id FROM projects WHERE id = ?").get(id)?.repo_id ?? null;
  const created = getProject(db, id, creator) as ProjectDetail;
  indexText(db, { kind: "project", item_id: String(id), repo_id: repoId, title: created.title, body: created.short_description });
  return created;
}

export interface ProjectUpdate {
  title?: string;
  short_description?: string;
  readme?: string;
  state?: "open" | "closed";
}

export function updateProject(db: Database, projectId: number, viewer: User, input: ProjectUpdate): ProjectDetail {
  const row = db.query<ProjectRow, [number]>("SELECT * FROM projects WHERE id = ?").get(projectId);
  if (!row) throw new ServiceError("not_found", "Project not found");
  const title = input.title === undefined ? row.title : checkTitle(input.title);
  const state = input.state ?? row.state;
  db.query(
    `UPDATE projects SET title = ?, short_description = ?, readme = ?, state = ?, closed_at = CASE WHEN ? = 'closed' THEN COALESCE(?, ${NOW}) ELSE NULL END, updated_at = ${NOW} WHERE id = ?`,
  ).run(title, input.short_description ?? row.short_description, input.readme ?? row.readme, state, state, row.closed_at, projectId);
  const fresh = getProject(db, projectId, viewer) as ProjectDetail;
  indexText(db, { kind: "project", item_id: String(projectId), repo_id: row.repo_id, title, body: fresh.short_description });
  return fresh;
}

export const closeProject = (db: Database, id: number, viewer: User): ProjectDetail => updateProject(db, id, viewer, { state: "closed" });
export const reopenProject = (db: Database, id: number, viewer: User): ProjectDetail => updateProject(db, id, viewer, { state: "open" });

export function deleteProject(db: Database, projectId: number): void {
  if (!db.query("SELECT id FROM projects WHERE id = ?").get(projectId)) throw new ServiceError("not_found", "Project not found");
  db.query("DELETE FROM projects WHERE id = ?").run(projectId);
  unindexText(db, "project", String(projectId));
}

// ---- list ----

function listWhere(db: Database, where: string, args: (string | number)[]): Project[] {
  return db.query<ProjectRow, (string | number)[]>(`SELECT * FROM projects WHERE ${where} ORDER BY id DESC`).all(...args).map((r) => toProject(db, r));
}

export const listUserProjects = (db: Database, userId: string): Project[] => listWhere(db, "owner_user_id = ?", [userId]);
export const listOrgProjects = (db: Database, orgId: string): Project[] => listWhere(db, "owner_org_id = ?", [orgId]);
export const listRepoProjects = (db: Database, repoId: number): Project[] => listWhere(db, "repo_id = ?", [repoId]);

// ---- fields ----

function fieldRow(db: Database, projectId: number, fieldId: number): FieldRow {
  const row = db.query<FieldRow, [number, number]>("SELECT * FROM project_fields WHERE project_id = ? AND id = ?").get(projectId, fieldId);
  if (!row) throw new ServiceError("not_found", "Field not found");
  return row;
}

export function createField(db: Database, projectId: number, input: { name: string; type: FieldType }): ProjectField {
  const name = input.name.trim();
  if (!name || name.length > 64) throw new ServiceError("invalid", "field name must be 1-64 characters");
  if (db.query("SELECT id FROM project_fields WHERE project_id = ? AND name = ?").get(projectId, name)) throw new ServiceError("conflict", "a field with that name exists");
  const row = db.query<FieldRow, [number, string, string]>("INSERT INTO project_fields (project_id, name, type) VALUES (?, ?, ?) RETURNING *").get(projectId, name, input.type) as FieldRow;
  return { id: row.id, name: row.name, type: row.type, options: [] };
}

export function updateField(db: Database, projectId: number, fieldId: number, input: { name?: string }): ProjectField {
  const row = fieldRow(db, projectId, fieldId);
  const name = input.name === undefined ? row.name : input.name.trim();
  if (!name || name.length > 64) throw new ServiceError("invalid", "field name must be 1-64 characters");
  db.query("UPDATE project_fields SET name = ? WHERE id = ?").run(name, row.id);
  return fieldsOf(db, projectId).find((f) => f.id === fieldId) as ProjectField;
}

/** Values and options go with it (cascade); items stay. */
export function deleteField(db: Database, projectId: number, fieldId: number): void {
  db.query("DELETE FROM project_fields WHERE id = ?").run(fieldRow(db, projectId, fieldId).id);
}

// ---- options ----

function optionRow(db: Database, fieldId: number, optionId: number): OptionRow {
  const row = db.query<OptionRow, [number, number]>("SELECT * FROM project_field_options WHERE field_id = ? AND id = ?").get(fieldId, optionId);
  if (!row) throw new ServiceError("not_found", "Option not found");
  return row;
}

export interface NewOption {
  name: string;
  color?: string;
  start_date?: string;
  duration_days?: number;
}

function checkHexColor(color: string | undefined): string {
  if (color === undefined) return "ededed";
  if (!/^#?[0-9a-fA-F]{6}$/.test(color)) throw new ServiceError("invalid", "color must be a 6-digit hex value");
  return color.replace("#", "").toLowerCase();
}

export function createOption(db: Database, projectId: number, fieldId: number, input: NewOption): ProjectFieldOption {
  const field = fieldRow(db, projectId, fieldId);
  if (field.type !== "status" && field.type !== "single_select" && field.type !== "iteration") throw new ServiceError("invalid", "only select-like fields have options");
  const name = input.name.trim();
  if (!name || name.length > 64) throw new ServiceError("invalid", "option name must be 1-64 characters");
  const position = (db.query<{ next: number}, [number]>("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM project_field_options WHERE field_id = ?").get(fieldId) ?? { next: 0 }).next;
  const row = db
    .query<OptionRow, [number, string, string, number, string | null, number | null]>(
      "INSERT INTO project_field_options (field_id, name, color, position, start_date, duration_days) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .get(fieldId, name, checkHexColor(input.color), position, input.start_date ?? null, input.duration_days ?? null) as OptionRow;
  return { id: row.id, name: row.name, color: row.color, position: row.position, start_date: row.start_date, duration_days: row.duration_days };
}

export function updateOption(db: Database, projectId: number, fieldId: number, optionId: number, input: Partial<NewOption>): ProjectFieldOption {
  fieldRow(db, projectId, fieldId);
  optionRow(db, fieldId, optionId);
  const name = input.name?.trim();
  if (input.name !== undefined && (!name || name.length > 64)) throw new ServiceError("invalid", "option name must be 1-64 characters");
  db.query("UPDATE project_field_options SET name = COALESCE(?, name), color = COALESCE(?, color), start_date = COALESCE(?, start_date), duration_days = COALESCE(?, duration_days) WHERE id = ?").run(
    name ?? null,
    input.color === undefined ? null : checkHexColor(input.color),
    input.start_date ?? null,
    input.duration_days ?? null,
    optionId,
  );
  return optionRow(db, fieldId, optionId);
}

export function deleteOption(db: Database, projectId: number, fieldId: number, optionId: number): void {
  fieldRow(db, projectId, fieldId);
  db.query("DELETE FROM project_field_options WHERE id = ?").run(optionRow(db, fieldId, optionId).id);
}

// ---- views ----

export interface NewView {
  name: string;
  layout?: ViewLayout;
  group_by?: number | null;
  visible_fields?: number[];
}

export function createView(db: Database, projectId: number, input: NewView): ProjectView {
  const name = input.name.trim();
  if (!name || name.length > 64) throw new ServiceError("invalid", "view name must be 1-64 characters");
  if (db.query("SELECT id FROM project_views WHERE project_id = ? AND name = ?").get(projectId, name)) throw new ServiceError("conflict", "a view with that name exists");
  if (input.group_by !== undefined && input.group_by !== null) fieldRow(db, projectId, input.group_by);
  const position = (db.query<{ next: number }, [number]>("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM project_views WHERE project_id = ?").get(projectId) ?? { next: 0 }).next;
  const row = db
    .query<{ id: number }, [number, string, string, number | null, string, number]>(
      "INSERT INTO project_views (project_id, name, layout, group_by, visible_fields, position) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .get(projectId, name, input.layout ?? "board", input.group_by ?? null, JSON.stringify(input.visible_fields ?? []), position) as { id: number };
  return viewsOf(db, projectId).find((v) => v.id === row.id) as ProjectView;
}

export function updateView(db: Database, projectId: number, viewId: number, input: Partial<NewView>): ProjectView {
  if (!db.query("SELECT id FROM project_views WHERE project_id = ? AND id = ?").get(projectId, viewId)) throw new ServiceError("not_found", "View not found");
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > 64) throw new ServiceError("invalid", "view name must be 1-64 characters");
  }
  if (input.group_by !== undefined && input.group_by !== null) fieldRow(db, projectId, input.group_by);
  db.query("UPDATE project_views SET name = COALESCE(?, name), layout = COALESCE(?, layout), group_by = COALESCE(?, group_by), visible_fields = COALESCE(?, visible_fields) WHERE id = ?").run(
    input.name ?? null,
    input.layout ?? null,
    input.group_by ?? null,
    input.visible_fields === undefined ? null : JSON.stringify(input.visible_fields),
    viewId,
  );
  return viewsOf(db, projectId).find((v) => v.id === viewId) as ProjectView;
}

export function deleteView(db: Database, projectId: number, viewId: number): void {
  if (!db.query("SELECT id FROM project_views WHERE project_id = ? AND id = ?").get(projectId, viewId)) throw new ServiceError("not_found", "View not found");
  db.query("DELETE FROM project_views WHERE id = ?").run(viewId);
}

// ---- items ----

function itemRow(db: Database, projectId: number, itemId: number, viewer: User): ItemRow {
  const row = db.query<ItemRow, [number, number]>("SELECT * FROM project_items WHERE project_id = ? AND id = ?").get(projectId, itemId);
  if (!row || (row.issue_id !== null && !readableIssue(db, viewer, row.issue_id))) throw new ServiceError("not_found", "Item not found");
  return row;
}

export type NewItem = { type: "draft"; title: string; body?: string } | { type: "issue"; repo: Repo; number: number };

export function addItem(db: Database, projectId: number, creator: User, input: NewItem): ProjectItem {
  const issueId =
    input.type === "issue"
      ? (db.query<{ id: number }, [number, number]>("SELECT id FROM issues WHERE repo_id = ? AND number = ?").get(input.repo.id, input.number)?.id ?? null)
      : null;
  if (input.type === "issue" && issueId === null) throw new ServiceError("not_found", "Issue not found");
  if (input.type === "issue" && db.query("SELECT id FROM project_items WHERE project_id = ? AND issue_id = ?").get(projectId, issueId)) {
    throw new ServiceError("conflict", "That issue is already in this project");
  }
  const title = input.type === "draft" ? input.title.trim() : "";
  if (input.type === "draft" && !title) throw new ServiceError("invalid", "draft items need a title");
  const id = db.transaction(() => {
    const res = db
      .query("INSERT INTO project_items (project_id, issue_id, draft_title, draft_body, created_by) VALUES (?, ?, ?, ?, ?)")
      .run(projectId, issueId, title, input.type === "draft" ? (input.body ?? "") : "", creator.id);
    return Number(res.lastInsertRowid);
  })();
  return itemsOf(db, projectId, creator).find((i) => i.id === id) as ProjectItem;
}

export function updateItem(db: Database, projectId: number, itemId: number, viewer: User, input: { title?: string; body?: string; archived?: boolean }): ProjectItem {
  const row = itemRow(db, projectId, itemId, viewer);
  const title = input.title === undefined ? row.draft_title : input.title.trim();
  if (input.title !== undefined && !title) throw new ServiceError("invalid", "title is required");
  db.query(`UPDATE project_items SET draft_title = ?, draft_body = ?, archived = ?, updated_at = ${NOW} WHERE id = ?`).run(
    title,
    input.body ?? row.draft_body,
    input.archived === undefined ? row.archived : input.archived ? 1 : 0,
    itemId,
  );
  return itemsOf(db, projectId, viewer).find((i) => i.id === itemId) as ProjectItem;
}

export function removeItem(db: Database, projectId: number, itemId: number, viewer: User): void {
  db.query("DELETE FROM project_items WHERE id = ?").run(itemRow(db, projectId, itemId, viewer).id);
}

/** Sets one field on one item. The value shape follows the field's type; `{}` clears it. */
export function setFieldValue(
  db: Database,
  projectId: number,
  itemId: number,
  fieldId: number,
  viewer: User,
  value: { option_id?: number; text?: string; number?: number; date?: string } | null,
): ProjectItem {
  const field = fieldRow(db, projectId, fieldId);
  itemRow(db, projectId, itemId, viewer);
  db.transaction(() => {
    db.query("DELETE FROM project_field_values WHERE item_id = ? AND field_id = ?").run(itemId, fieldId);
    if (value === null) return;
    if (field.type === "status" || field.type === "single_select" || field.type === "iteration") {
      if (value.option_id === undefined) throw new ServiceError("invalid", "this field takes an option_id");
      optionRow(db, field.id, value.option_id);
      db.query("INSERT INTO project_field_values (item_id, field_id, option_id) VALUES (?, ?, ?)").run(itemId, fieldId, value.option_id);
    } else if (field.type === "text") {
      if (value.text === undefined) throw new ServiceError("invalid", "this field takes text");
      db.query("INSERT INTO project_field_values (item_id, field_id, value_text) VALUES (?, ?, ?)").run(itemId, fieldId, value.text);
    } else if (field.type === "number") {
      if (value.number === undefined || !Number.isFinite(value.number)) throw new ServiceError("invalid", "this field takes a number");
      db.query("INSERT INTO project_field_values (item_id, field_id, value_number) VALUES (?, ?, ?)").run(itemId, fieldId, value.number);
    } else {
      if (value.date === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) throw new ServiceError("invalid", "this field takes a date (YYYY-MM-DD)");
      db.query("INSERT INTO project_field_values (item_id, field_id, value_date) VALUES (?, ?, ?)").run(itemId, fieldId, value.date);
    }
    db.query(`UPDATE project_items SET updated_at = ${NOW} WHERE id = ?`).run(itemId);
  })();
  return itemsOf(db, projectId, viewer).find((i) => i.id === itemId) as ProjectItem;
}
