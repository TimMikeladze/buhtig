import type { Database } from "bun:sqlite";
import * as gb from "../git/browse.ts";
import * as gm from "../git/merge.ts";
import { atLeast } from "../perm.ts";
import type { AppContext } from "../server.ts";
import { ServiceError } from "./errors.ts";
import { events } from "./events.ts";
import { getIssue, MAX_BODY, nextNumber, type Actor, type Issue, type UserRef } from "./issues.ts";
import { isMirror } from "./mirrors.ts";
import { requiredApprovals } from "./protections.ts";
import { recordPush } from "./pushes.ts";
import { repoDir, type Repo } from "./repos.ts";

export type MergeMethod = "merge" | "squash";
export type MergeableState = "clean" | "conflict" | "unknown";
export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
export type ReviewState = "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";

export interface PullRequest extends Omit<Issue, "kind"> {
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
  merged: boolean;
  merged_at: string | null;
  merged_by: UserRef | null;
  merge_method: MergeMethod | null;
  merge_commit_sha: string | null;
  /** Reviewers whose latest approving / change-requesting review still stands. */
  approvals: number;
  changes_requested: number;
  /** Only set when mergeability was computed (single-PR reads), and only for open PRs; null while unknown. */
  mergeable?: boolean | null;
  mergeable_state?: MergeableState;
  /** Paths git could not merge, when `mergeable_state` is "conflict". */
  conflicting_files?: string[];
}

export interface Review {
  id: number;
  pull_number: number;
  user: UserRef;
  state: ReviewState;
  body: string;
  commit_sha: string;
  submitted_at: string;
}

interface PullRow {
  id: number;
  number: number;
  state: "open" | "closed";
  author_id: string | null;
  head_ref: string;
  base_ref: string;
  head_sha: string;
  base_sha: string;
  merged: number;
  merged_at: string | null;
  merged_by: string | null;
  merge_method: MergeMethod | null;
  merge_commit_sha: string | null;
  title: string;
  body: string;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const PULL_SELECT = `SELECT i.id, i.number, i.state, i.author_id, i.title, i.body, p.head_ref, p.base_ref, p.head_sha, p.base_sha,
    p.merged, p.merged_at, p.merged_by, p.merge_method, p.merge_commit_sha
  FROM issues i JOIN pulls p ON p.issue_id = i.id`;

const need = (actor: Actor, level: "read" | "write", what: string): void => {
  if (!atLeast(actor.permission, level)) throw new ServiceError("forbidden", `${level} access required to ${what}`);
};

/** Throws not_found unless `number` is a pull request of this repo (an issue number is not one). */
export function assertPull(db: Database, repo: Repo, number: number): void {
  pullRow(db, repo, number);
}

function pullRow(db: Database, repo: Repo, number: number): PullRow {
  const row = db.query<PullRow, [number, number]>(`${PULL_SELECT} WHERE i.repo_id = ? AND i.number = ?`).get(repo.id, number);
  if (!row) throw new ServiceError("not_found", `pull request #${number} not found`);
  return row;
}

const userRef = (db: Database, id: string | null): UserRef => {
  const row = id
    ? db
        .query<{ id: string; username: string; displayUsername: string | null }, [string]>(
          "SELECT id, username, displayUsername FROM user WHERE id = ?",
        )
        .get(id)
    : null;
  // A deleted user leaves their reviews and merges behind, attributed to a ghost.
  return row ? { id: row.id, username: row.displayUsername || row.username } : { id: "", username: "ghost" };
};

function checkTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new ServiceError("invalid", "title is required");
  if (t.length > 256) throw new ServiceError("invalid", "title must be at most 256 characters");
  return t;
}

function checkBody(body: string): string {
  if (body.length > MAX_BODY) throw new ServiceError("invalid", `body must be at most ${MAX_BODY} characters`);
  return body;
}

// ---- reviews ----

/** Each reviewer's latest approve / request-changes review decides; comments never change a reviewer's standing. */
function standing(db: Database, issueId: number): { approvals: number; changes_requested: number } {
  const rows = db
    .query<{ state: ReviewState }, [number]>(
      `SELECT r.state FROM pull_reviews r WHERE r.issue_id = ? AND r.state != 'COMMENTED'
         AND r.id = (SELECT MAX(id) FROM pull_reviews x WHERE x.issue_id = r.issue_id AND x.author_id = r.author_id AND x.state != 'COMMENTED')`,
    )
    .all(issueId);
  return { approvals: rows.filter((r) => r.state === "APPROVED").length, changes_requested: rows.filter((r) => r.state === "CHANGES_REQUESTED").length };
}

/** Number of reviewers whose current standing is an approval (used by merge gates). */
export function countApprovals(db: Database, repo: Repo, number: number): number {
  return standing(db, pullRow(db, repo, number).id).approvals;
}

// ---- reading ----

/** Current tips of the repo's branches; an open PR follows them. */
async function branchTips(dir: string): Promise<Map<string, string>> {
  return new Map((await gb.listRefs(dir, "refs/heads/")).map((r) => [r.name, r.sha]));
}

/** Brings an open PR's stored head/base shas up to date with the branches. Closed and merged PRs keep theirs. */
function follow(db: Database, row: PullRow, tips: Map<string, string>): PullRow {
  if (row.state !== "open") return row;
  const head = tips.get(row.head_ref) ?? row.head_sha;
  const base = tips.get(row.base_ref) ?? row.base_sha;
  if (head === row.head_sha && base === row.base_sha) return row;
  db.query("UPDATE pulls SET head_sha = ?, base_sha = ? WHERE issue_id = ?").run(head, base, row.id);
  if (head !== row.head_sha) db.query(`UPDATE issues SET updated_at = ${NOW} WHERE id = ?`).run(row.id);
  return { ...row, head_sha: head, base_sha: base };
}

export interface Mergeability {
  state: MergeableState;
  tree?: string;
  files?: string[];
}

/** Clean, conflict or unknown, from an in-memory `git merge-tree --write-tree`. */
export async function mergeability(dir: string, baseSha: string, headSha: string): Promise<Mergeability> {
  const r = await gm.mergeTree(dir, baseSha, headSha);
  if (r.status === "unknown") return { state: "unknown" };
  return r.status === "clean" ? { state: "clean", tree: r.tree } : { state: "conflict", tree: r.tree, files: r.files };
}

function toPull(db: Database, repo: Repo, row: PullRow, extra: Mergeability | null): PullRequest {
  const { kind: _kind, ...issue } = getIssue(db, repo, row.number);
  const pr: PullRequest = {
    ...issue,
    head: { ref: row.head_ref, sha: row.head_sha },
    base: { ref: row.base_ref, sha: row.base_sha },
    merged: row.merged === 1,
    merged_at: row.merged_at,
    merged_by: row.merged_by === null ? null : userRef(db, row.merged_by),
    merge_method: row.merge_method,
    merge_commit_sha: row.merge_commit_sha,
    ...standing(db, row.id),
  };
  if (extra) {
    pr.mergeable = extra.state === "clean" ? true : extra.state === "conflict" ? false : null;
    pr.mergeable_state = extra.state;
    if (extra.files) pr.conflicting_files = extra.files;
  }
  return pr;
}

/** A pull request; for an open one, with mergeability computed against the branches' current tips. */
export async function getPull(db: Database, dataDir: string, repo: Repo, number: number): Promise<PullRequest> {
  const dir = repoDir(dataDir, repo);
  const row = follow(db, pullRow(db, repo, number), await branchTips(dir));
  return toPull(db, repo, row, row.state === "open" ? await mergeability(dir, row.base_sha, row.head_sha) : null);
}

export interface PullFilter {
  state?: "open" | "closed" | "all";
  head?: string;
  base?: string;
  sort?: "created" | "updated";
  direction?: "asc" | "desc";
}

/** Pull requests of a repo. Mergeability is left out of listings; read a single PR for it. */
export async function listPulls(db: Database, dataDir: string, repo: Repo, filter: PullFilter = {}): Promise<PullRequest[]> {
  const where = ["i.repo_id = ?", "i.kind = 'pull'"];
  const args: (string | number)[] = [repo.id];
  const state = filter.state ?? "open";
  if (state !== "all") {
    where.push("i.state = ?");
    args.push(state);
  }
  if (filter.head) {
    where.push("p.head_ref = ?");
    args.push(filter.head);
  }
  if (filter.base) {
    where.push("p.base_ref = ?");
    args.push(filter.base);
  }
  const order = filter.sort === "updated" ? "i.updated_at" : "i.created_at";
  const dir = filter.direction === "asc" ? "ASC" : "DESC";
  const rows = db.query<PullRow, (string | number)[]>(`${PULL_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} ${dir}, i.number ${dir}`).all(...args);
  const tips = await branchTips(repoDir(dataDir, repo));
  return rows.map((r) => toPull(db, repo, follow(db, r, tips), null));
}

/** Commits of the PR (`base..head`, oldest first). */
export async function listPullCommits(db: Database, dataDir: string, repo: Repo, number: number): Promise<gb.CommitInfo[]> {
  const dir = repoDir(dataDir, repo);
  const row = follow(db, pullRow(db, repo, number), await branchTips(dir));
  return gb.logCommits(dir, { rev: `${row.base_sha}..${row.head_sha}`, limit: 250, reverse: true });
}

/** Files the PR changes: the diff from the merge base of base and head to head. */
export async function listPullFiles(db: Database, dataDir: string, repo: Repo, number: number): Promise<gb.DiffFile[]> {
  const dir = repoDir(dataDir, repo);
  const row = follow(db, pullRow(db, repo, number), await branchTips(dir));
  const mb = await gb.mergeBase(dir, row.base_sha, row.head_sha);
  return gb.diffFiles(dir, mb ?? row.base_sha, row.head_sha);
}

// ---- events ----

function emitPull(repo: Repo, actor: Actor, number: number, action: string, pr: PullRequest): void {
  events.emit({ type: "pull_request", action, repo, sender: actor.user, payload: { action, number, pull_request: pr } });
}

// ---- writing ----

export interface NewPull {
  title: string;
  body?: string;
  head: string;
  /** Defaults to the repo's default branch. */
  base?: string;
}

function openDuplicate(db: Database, repo: Repo, head: string, base: string, exceptId = 0): PullRow | null {
  return db
    .query<PullRow, [number, string, string, number]>(`${PULL_SELECT} WHERE i.repo_id = ? AND i.state = 'open' AND p.head_ref = ? AND p.base_ref = ? AND i.id != ?`)
    .get(repo.id, head, base, exceptId);
}

/** Opens a pull request from `head` into `base`, both branches of this repo. Needs write access. */
export async function createPull(db: Database, dataDir: string, repo: Repo, actor: Actor, input: NewPull): Promise<PullRequest> {
  need(actor, "write", "open a pull request");
  const title = checkTitle(input.title);
  const body = checkBody(input.body ?? "");
  const baseRef = input.base ?? repo.default_branch;
  const headRef = input.head;
  if (headRef === baseRef) throw new ServiceError("invalid", "head and base must be different branches");
  const dir = repoDir(dataDir, repo);
  const tips = await branchTips(dir);
  const headSha = tips.get(headRef);
  const baseSha = tips.get(baseRef);
  if (!headSha) throw new ServiceError("invalid", `head branch ${headRef} not found`);
  if (!baseSha) throw new ServiceError("invalid", `base branch ${baseRef} not found`);
  if ((await gb.countRevs(dir, `${baseSha}..${headSha}`)) === 0) throw new ServiceError("invalid", `no commits between ${baseRef} and ${headRef}`);

  const number = db.transaction(() => {
    const dup = openDuplicate(db, repo, headRef, baseRef);
    if (dup) throw new ServiceError("conflict", `pull request #${dup.number} already exists for ${headRef} into ${baseRef}`);
    const n = nextNumber(db, repo.id);
    const issue = db
      .query<{ id: number }, [number, number, string, string, string]>("INSERT INTO issues (repo_id, number, kind, title, body, author_id) VALUES (?, ?, 'pull', ?, ?, ?) RETURNING id")
      .get(repo.id, n, title, body, actor.user.id) as { id: number };
    db.query("INSERT INTO pulls (issue_id, head_ref, base_ref, head_sha, base_sha) VALUES (?, ?, ?, ?, ?)").run(issue.id, headRef, baseRef, headSha, baseSha);
    return n;
  })();
  const pr = await getPull(db, dataDir, repo, number);
  emitPull(repo, actor, number, "opened", pr);
  return pr;
}

export interface PullUpdate {
  title?: string;
  body?: string;
  state?: "open" | "closed";
}

/** The author (or a writer) edits title and body and closes or reopens. A merged pull request stays merged. */
export async function updatePull(db: Database, dataDir: string, repo: Repo, actor: Actor, number: number, input: PullUpdate): Promise<PullRequest> {
  const row = pullRow(db, repo, number);
  need(actor, "read", "edit a pull request");
  if (row.author_id !== actor.user.id && !atLeast(actor.permission, "write")) throw new ServiceError("forbidden", "write access required to edit someone else's pull request");
  const title = input.title === undefined ? row.title : checkTitle(input.title);
  const body = input.body === undefined ? row.body : checkBody(input.body);
  const changeState = input.state !== undefined && input.state !== row.state;
  if (changeState && row.merged) throw new ServiceError("conflict", "a merged pull request cannot be reopened");

  if (changeState && input.state === "open") {
    const tips = await branchTips(repoDir(dataDir, repo));
    if (!tips.has(row.head_ref) || !tips.has(row.base_ref)) throw new ServiceError("conflict", "the head or base branch no longer exists");
    if (openDuplicate(db, repo, row.head_ref, row.base_ref, row.id)) throw new ServiceError("conflict", "another open pull request exists for these branches");
  }

  const actions: string[] = [];
  db.transaction(() => {
    if (title !== row.title || body !== row.body) {
      db.query("UPDATE issues SET title = ?, body = ? WHERE id = ?").run(title, body, row.id);
      actions.push("edited");
    }
    if (changeState) {
      db.query(`UPDATE issues SET state = ?, closed_at = ${input.state === "closed" ? NOW : "NULL"} WHERE id = ?`).run(input.state as string, row.id);
      actions.push(input.state === "closed" ? "closed" : "reopened");
    }
    if (actions.length) db.query(`UPDATE issues SET updated_at = ${NOW} WHERE id = ?`).run(row.id);
  })();
  const pr = await getPull(db, dataDir, repo, number);
  for (const action of actions) emitPull(repo, actor, number, action, pr);
  return pr;
}

export const closePull = (db: Database, dataDir: string, repo: Repo, actor: Actor, number: number) => updatePull(db, dataDir, repo, actor, number, { state: "closed" });
export const reopenPull = (db: Database, dataDir: string, repo: Repo, actor: Actor, number: number) => updatePull(db, dataDir, repo, actor, number, { state: "open" });

// ---- reviews ----

const STATE_OF: Record<ReviewEvent, ReviewState> = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" };

interface ReviewRow {
  id: number;
  issue_id: number;
  author_id: string | null;
  state: ReviewState;
  body: string;
  commit_sha: string;
  created_at: string;
}

function toReview(db: Database, row: ReviewRow, number: number): Review {
  return { id: row.id, pull_number: number, user: userRef(db, row.author_id), state: row.state, body: row.body, commit_sha: row.commit_sha, submitted_at: row.created_at };
}

export function listReviews(db: Database, repo: Repo, number: number): Review[] {
  const row = pullRow(db, repo, number);
  return db
    .query<ReviewRow, [number]>("SELECT * FROM pull_reviews WHERE issue_id = ? ORDER BY id")
    .all(row.id)
    .map((r) => toReview(db, r, number));
}

/**
 * Submits a review. Anyone who can read may comment; approving or requesting changes needs write access, an open
 * pull request and someone other than its author. Approve needs no text; the other two do.
 */
export async function createReview(db: Database, dataDir: string, repo: Repo, actor: Actor, number: number, input: { event: ReviewEvent; body?: string }): Promise<Review> {
  need(actor, input.event === "COMMENT" ? "read" : "write", input.event === "COMMENT" ? "review" : "approve or request changes");
  const dir = repoDir(dataDir, repo);
  const row = follow(db, pullRow(db, repo, number), await branchTips(dir));
  const body = checkBody(input.body ?? "");
  if (input.event !== "APPROVE" && !body.trim()) throw new ServiceError("invalid", "body is required");
  if (input.event !== "COMMENT") {
    if (row.state !== "open") throw new ServiceError("conflict", "only open pull requests can be approved or have changes requested");
    if (row.author_id === actor.user.id) throw new ServiceError("forbidden", "you cannot review your own pull request");
  }
  const created = db
    .query<ReviewRow, [number, string, ReviewState, string, string]>("INSERT INTO pull_reviews (issue_id, author_id, state, body, commit_sha) VALUES (?, ?, ?, ?, ?) RETURNING *")
    .get(row.id, actor.user.id, STATE_OF[input.event], body, row.head_sha) as ReviewRow;
  db.query(`UPDATE issues SET updated_at = ${NOW} WHERE id = ?`).run(row.id);
  const review = toReview(db, created, number);
  events.emit({
    type: "pull_request_review",
    action: "submitted",
    repo,
    sender: actor.user,
    payload: { action: "submitted", review, pull_request: toPull(db, repo, row, null) },
  });
  return review;
}

// ---- merging ----

export interface MergeInput {
  method?: MergeMethod;
  /** Commit title and message for the new commit; sensible defaults otherwise. */
  commit_title?: string;
  commit_message?: string;
  /** If given, the merge only happens when the head branch is still at this sha. */
  sha?: string;
}

export interface MergeOutput {
  merged: true;
  sha: string;
  method: MergeMethod;
  message: string;
}

function mergeMessage(row: PullRow, method: MergeMethod, input: MergeInput): string {
  if (method === "merge") {
    const title = input.commit_title?.trim() || `Merge pull request #${row.number} from ${row.head_ref}`;
    const rest = input.commit_message ?? row.title;
    return rest ? `${title}\n\n${rest}` : title;
  }
  const title = input.commit_title?.trim() || `${row.title} (#${row.number})`;
  const rest = input.commit_message ?? row.body;
  return rest.trim() ? `${title}\n\n${rest}` : title;
}

/**
 * Merges an open pull request into its base branch with plumbing only: `merge-tree` for the tree, `commit-tree` for
 * the commit and `update-ref` with the old value to advance the branch. Needs write access. Fails with a conflict
 * when the PR is closed, not mergeable, or the branches moved during the merge.
 */
export async function mergePull(ctx: AppContext, repo: Repo, actor: Actor, number: number, input: MergeInput = {}): Promise<MergeOutput> {
  const { db, dataDir } = ctx;
  need(actor, "write", "merge a pull request");
  // A mirror's refs belong to its upstream; a merge here would be undone by the next sync.
  if (isMirror(db, repo.id)) throw new ServiceError("forbidden", "this repository is a mirror and is read-only; remove the mirror to merge");
  const method = input.method ?? "merge";
  const dir = repoDir(dataDir, repo);
  const row = follow(db, pullRow(db, repo, number), await branchTips(dir));
  if (row.merged) throw new ServiceError("conflict", "pull request is already merged");
  if (row.state !== "open") throw new ServiceError("conflict", "pull request is closed");
  if (input.sha && input.sha !== row.head_sha) throw new ServiceError("conflict", "head branch was modified; review the changes and try again");
  const tips = await branchTips(dir);
  if (!tips.has(row.head_ref) || !tips.has(row.base_ref)) throw new ServiceError("conflict", "the head or base branch no longer exists");
  if (await gm.isAncestor(dir, row.head_sha, row.base_sha)) throw new ServiceError("conflict", "there is nothing to merge: the base branch already contains the head");

  const required = requiredApprovals(db, repo.id, row.base_ref);
  const approvals = standing(db, row.id).approvals;
  if (approvals < required) {
    throw new ServiceError("conflict", `branch ${row.base_ref} is protected: ${required} approving review${required === 1 ? "" : "s"} required, ${approvals} given`);
  }

  const m = await mergeability(dir, row.base_sha, row.head_sha);
  if (m.state === "conflict") throw new ServiceError("conflict", `pull request has merge conflicts in: ${(m.files ?? []).join(", ")}`);
  if (m.state !== "clean" || !m.tree) throw new ServiceError("conflict", "mergeability could not be determined");

  const message = mergeMessage(row, method, input);
  let result: gm.MergeResult;
  try {
    result = await gm.writeMerge({ dir, baseRef: `refs/heads/${row.base_ref}`, base: row.base_sha, head: row.head_sha, tree: m.tree, method, message });
  } catch (err) {
    if (err instanceof gm.RefMovedError) throw new ServiceError("conflict", "base branch was modified; try again");
    throw err;
  }

  db.transaction(() => {
    db.query("UPDATE pulls SET merged = 1, merged_at = " + NOW + ", merged_by = ?, merge_method = ?, merge_commit_sha = ? WHERE issue_id = ?").run(actor.user.id, method, result.sha, row.id);
    db.query(`UPDATE issues SET state = 'closed', closed_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`).run(row.id);
  })();

  const pr = toPull(db, repo, pullRow(db, repo, number), null);
  emitPull(repo, actor, number, "closed", pr);
  await recordPush(ctx, { repo, pusher: actor.user, updates: [{ ref: `refs/heads/${row.base_ref}`, old: result.previous, new: result.sha }] });
  return { merged: true, sha: result.sha, method, message };
}
