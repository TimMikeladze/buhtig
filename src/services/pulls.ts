import type { Database } from "bun:sqlite";
import * as gb from "../git/browse.ts";
import * as gm from "../git/merge.ts";
import { git } from "../git/exec.ts";
import { atLeast } from "../perm.ts";
import type { AppContext } from "../server.ts";
import { ServiceError } from "./errors.ts";
import { events } from "./events.ts";
import { getIssue, MAX_BODY, nextNumber, type Actor, type Issue, type UserRef } from "./issues.ts";
import { isMirror } from "./mirrors.ts";
import { codeownersGate } from "./codeowners.ts";
import { requiredApprovals, requiresCodeowners } from "./protections.ts";
import { recordPush } from "./pushes.ts";
import { getRepoById, permissionFor, repoDir, type Repo } from "./repos.ts";
import { indexIssueRow } from "./search-index.ts";
import { getUserById, getUserByUsername, type User } from "./users.ts";

export type MergeMethod = "merge" | "squash";
export type MergeableState = "clean" | "conflict" | "unknown";
export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
export type ReviewState = "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";

export interface PullRequest extends Omit<Issue, "kind"> {
  head: { ref: string; sha: string; /** `owner/name` when the head is another repo (a fork); null otherwise. */ repo: string | null; label: string };
  base: { ref: string; sha: string };
  /** Usernames whose review is requested. */
  requested_reviewers: string[];
  draft: boolean;
  merged: boolean;
  merged_at: string | null;
  merged_by: UserRef | null;
  merge_method: MergeMethod | null;
  merge_commit_sha: string | null;
  /** Current-head approvals from existing, unbanned reviewers with write access. */
  approvals: number;
  /** Reviewers whose latest change-requesting review still stands. */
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
  draft: number;
  merged: number;
  head_repo_id: number | null;
  merged_at: string | null;
  merged_by: string | null;
  merge_method: MergeMethod | null;
  merge_commit_sha: string | null;
  title: string;
  body: string;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const PULL_SELECT = `SELECT i.id, i.number, i.state, i.author_id, i.title, i.body, p.head_ref, p.base_ref, p.head_sha, p.base_sha,
    p.draft, p.merged, p.head_repo_id, p.merged_at, p.merged_by, p.merge_method, p.merge_commit_sha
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
function standing(db: Database, repo: Repo, row: PullRow): { approvals: number; changes_requested: number } {
  const rows = standingRows(db, repo, row);
  return { approvals: rows.filter((r) => r.state === "APPROVED").length, changes_requested: rows.filter((r) => r.state === "CHANGES_REQUESTED").length };
}

interface StandingRow {
  state: ReviewState;
  author: string | null;
}

/** The standing reviews with reviewer usernames (the CODEOWNERS gate matches on those). */
function standingRows(db: Database, repo: Repo, row: PullRow): StandingRow[] {
  return db
    .query<{ state: ReviewState; author_id: string | null; commit_sha: string }, [number]>(
      `SELECT r.state, r.author_id, r.commit_sha FROM pull_reviews r
       WHERE r.issue_id = ? AND r.state != 'COMMENTED'
         AND r.id = (SELECT MAX(id) FROM pull_reviews x WHERE x.issue_id = r.issue_id AND x.author_id = r.author_id AND x.state != 'COMMENTED')`,
    )
    .all(row.id)
    .flatMap((review): StandingRow[] => {
      if (review.state !== "APPROVED") return [{ state: review.state, author: null }];
      if (review.commit_sha !== row.head_sha || !review.author_id) return [];
      const user = getUserById(db, review.author_id);
      if (!user || user.banned || !atLeast(permissionFor(db, user, repo), "write")) return [];
      return [{ state: review.state, author: user.username }];
    });
}

/** Number of reviewers whose current standing is an approval (used by merge gates). */
export function countApprovals(db: Database, repo: Repo, number: number): number {
  return standing(db, repo, pullRow(db, repo, number)).approvals;
}

// ---- review requests ----

/** Usernames whose review is requested on a PR. */
export function requestedReviewers(db: Database, issueId: number): string[] {
  return db
    .query<{ displayUsername: string | null; username: string }, [number]>(
      "SELECT u.displayUsername, u.username FROM pull_review_requests q JOIN user u ON u.id = q.user_id WHERE q.issue_id = ? ORDER BY u.username",
    )
    .all(issueId)
    .map((u) => u.displayUsername || u.username);
}

/** Adds review requests (write access, triage). Requested users must be able to read the repo. */
export function requestReviewers(db: Database, repo: Repo, actor: Actor, number: number, usernames: string[], remove = false): string[] {
  need(actor, "write", "request reviewers");
  const row = pullRow(db, repo, number);
  const author = row.author_id ? (db.query<{ username: string }, [string]>("SELECT COALESCE(displayUsername, username) AS username FROM user WHERE id = ?").get(row.author_id)?.username ?? null) : null;
  for (const name of usernames) {
    const user = getUserByUsername(db, name);
    if (!user) throw new ServiceError("invalid", `user ${name} not found`);
    if (remove) {
      db.query("DELETE FROM pull_review_requests WHERE issue_id = ? AND user_id = ?").run(row.id, user.id);
    } else {
      if (permissionFor(db, user, repo) === "none") throw new ServiceError("invalid", `${name} cannot read this repository`);
      if (user.username === author || user.username === actor.user.username) continue; // GitHub never requests the author.
      db.query("INSERT OR IGNORE INTO pull_review_requests (issue_id, user_id) VALUES (?, ?)").run(row.id, user.id);
    }
  }
  return requestedReviewers(db, row.id);
}

// ---- reading ----

/** Current tips of the repo's branches; an open PR follows them. */
async function branchTips(dir: string): Promise<Map<string, string>> {
  return new Map((await gb.listRefs(dir, "refs/heads/")).map((r) => [r.name, r.sha]));
}

/** Brings an open PR's stored base sha up to date with the branch. Head follows too — for a same-repo
 * PR from the branch tips, for a cross-repo PR from the fork's tip (synced by syncPullHead). */
function follow(db: Database, row: PullRow, tips: Map<string, string>): PullRow {
  if (row.state !== "open") return row;
  const base = tips.get(row.base_ref) ?? row.base_sha;
  const head = row.head_repo_id !== null ? row.head_sha : (tips.get(row.head_ref) ?? row.head_sha);
  if (head === row.head_sha && base === row.base_sha) return row;
  db.query("UPDATE pulls SET head_sha = ?, base_sha = ? WHERE issue_id = ?").run(head, base, row.id);
  if (head !== row.head_sha) db.query(`UPDATE issues SET updated_at = ${NOW} WHERE id = ?`).run(row.id);
  return { ...row, head_sha: head, base_sha: base };
}

/**
 * Publishes the current PR head as `refs/pull/<n>/head`. Forks fetch their objects into the base
 * repo; same-repo heads update a local ref, including missing refs on older PRs.
 */
async function syncPullHead(db: Database, dataDir: string, repo: Repo, row: PullRow): Promise<PullRow> {
  const dir = repoDir(dataDir, repo);
  if (row.head_repo_id === null) {
    const ref = `refs/pull/${row.number}/head`;
    if (await gb.resolveCommit(dir, ref) !== row.head_sha) {
      const published = await git(["update-ref", ref, row.head_sha], { cwd: dir });
      if (published.code !== 0) throw new ServiceError("conflict", "publishing the pull request head failed; try again");
    }
    return row;
  }
  if (row.state !== "open") return row;
  const fork = getRepoById(db, row.head_repo_id);
  if (!fork) return row;
  const tip = await gb.resolveCommit(repoDir(dataDir, fork), `refs/heads/${row.head_ref}`);
  if (!tip) return row;
  if (tip !== row.head_sha) {
    const fetched = await git(["fetch", "--quiet", "--force", repoDir(dataDir, fork), `${tip}:refs/pull/${row.number}/head`], { cwd: dir });
    if (fetched.code !== 0) throw new ServiceError("conflict", "fetching the current head from the fork failed; try again");
    db.query("UPDATE pulls SET head_sha = ? WHERE issue_id = ?").run(tip, row.id);
    return { ...row, head_sha: tip };
  }
  return row;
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
  const headRepo = row.head_repo_id !== null ? getRepoById(db, row.head_repo_id) : null;
  const pr: PullRequest = {
    ...issue,
    head: {
      ref: row.head_ref,
      sha: row.head_sha,
      repo: headRepo ? `${headRepo.owner}/${headRepo.name}` : null,
      label: headRepo ? `${headRepo.owner}:${row.head_ref}` : row.head_ref,
    },
    base: { ref: row.base_ref, sha: row.base_sha },
    requested_reviewers: requestedReviewers(db, row.id),
    draft: row.draft === 1,
    merged: row.merged === 1,
    merged_at: row.merged_at,
    merged_by: row.merged_by === null ? null : userRef(db, row.merged_by),
    merge_method: row.merge_method,
    merge_commit_sha: row.merge_commit_sha,
    ...standing(db, repo, row),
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
  const followed = follow(db, pullRow(db, repo, number), await branchTips(dir));
  const row = await syncPullHead(db, dataDir, repo, followed);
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
  // `head` is a branch, or `owner:branch` for a cross-repo PR (GitHub's format): a fork of this repo.
  if (filter.head) {
    const colon = filter.head.indexOf(":");
    if (colon > 0) {
      const owner = filter.head.slice(0, colon);
      const branch = filter.head.slice(colon + 1);
      const fork = db.query<{ id: number }, [number, string, string]>(
        `SELECT r.id FROM repos r
          LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id
          WHERE r.forked_from_id = ? AND COALESCE(u.username, o.slug) = ? COLLATE NOCASE AND r.name = ?`,
      ).get(repo.id, owner, repo.name);
      if (!fork) return [];
      where.push("p.head_repo_id = ? AND p.head_ref = ?");
      args.push(fork.id, branch);
    } else {
      where.push("p.head_ref = ? AND p.head_repo_id IS NULL");
      args.push(filter.head);
    }
  }
  if (filter.base) {
    where.push("p.base_ref = ?");
    args.push(filter.base);
  }
  const order = filter.sort === "updated" ? "i.updated_at" : "i.created_at";
  const dir = filter.direction === "asc" ? "ASC" : "DESC";
  const rows = db.query<PullRow, (string | number)[]>(`${PULL_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} ${dir}, i.number ${dir}`).all(...args);
  const tips = await branchTips(repoDir(dataDir, repo));
  const synced: PullRow[] = [];
  for (const r of rows) synced.push(await syncPullHead(db, dataDir, repo, follow(db, r, tips)));
  return synced.map((r) => toPull(db, repo, r, null));
}

/** Commits of the PR (`base..head`, oldest first). */
export async function listPullCommits(db: Database, dataDir: string, repo: Repo, number: number): Promise<gb.CommitInfo[]> {
  const dir = repoDir(dataDir, repo);
  const row = await syncPullHead(db, dataDir, repo, follow(db, pullRow(db, repo, number), await branchTips(dir)));
  return gb.logCommits(dir, { rev: `${row.base_sha}..${row.head_sha}`, limit: 250, reverse: true });
}

/** Files the PR changes: the diff from the merge base of base and head to head. */
export async function listPullFiles(db: Database, dataDir: string, repo: Repo, number: number): Promise<gb.DiffFile[]> {
  const dir = repoDir(dataDir, repo);
  const row = await syncPullHead(db, dataDir, repo, follow(db, pullRow(db, repo, number), await branchTips(dir)));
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
  draft?: boolean;
}

function openDuplicate(db: Database, repo: Repo, headRepoId: number | null, head: string, base: string, exceptId = 0): PullRow | null {
  return db
    .query<PullRow, [number, number | null, string, string, number]>(
      `${PULL_SELECT} WHERE i.repo_id = ? AND i.state = 'open' AND p.head_repo_id IS ? AND p.head_ref = ? AND p.base_ref = ? AND i.id != ?`,
    )
    .get(repo.id, headRepoId, head, base, exceptId);
}

/** Resolves `head` — `branch` or `owner:branch` (a fork of this repo) — to its repo, branch and tip. */
async function resolveHead(db: Database, dataDir: string, repo: Repo, actor: Actor, head: string): Promise<{ repoId: number | null; ref: string; sha: string }> {
  const colon = head.indexOf(":");
  if (colon <= 0) {
    const sha = (await branchTips(repoDir(dataDir, repo))).get(head);
    if (!sha) throw new ServiceError("invalid", `head branch ${head} not found`);
    return { repoId: null, ref: head, sha };
  }
  const owner = head.slice(0, colon);
  const ref = head.slice(colon + 1);
  const fork = db.query<Repo, [number, string, string]>(
    `SELECT r.*, COALESCE(u.displayUsername, u.username, o.slug) AS owner,
       CASE WHEN r.owner_org_id IS NULL THEN 'user' ELSE 'org' END AS owner_type
     FROM repos r LEFT JOIN user u ON u.id = r.owner_user_id LEFT JOIN organization o ON o.id = r.owner_org_id
     WHERE r.forked_from_id = ? AND COALESCE(u.username, o.slug) = ? COLLATE NOCASE AND r.name = ?`,
  ).get(repo.id, owner, repo.name);
  if (!fork) throw new ServiceError("invalid", `no fork of ${repo.owner}/${repo.name} owned by ${owner}`);
  // Carding commits from the fork needs read access to it.
  if (permissionFor(db, actor.user, fork) === "none") throw new ServiceError("forbidden", `you cannot read ${owner}/${fork.name}`);
  const sha = await gb.resolveCommit(repoDir(dataDir, fork), `refs/heads/${ref}`);
  if (!sha) throw new ServiceError("invalid", `head branch ${ref} not found in ${owner}/${fork.name}`);
  return { repoId: fork.id, ref, sha };
}

/** Opens a pull request from `head` into `base` — both branches of this repo, or `head` a fork's
 * `owner:branch` (GitHub's cross-repo format). The fork's objects are fetched into this repo so
 * diff and merge work locally. Needs write here; read on the fork. */
export async function createPull(db: Database, dataDir: string, repo: Repo, actor: Actor, input: NewPull): Promise<PullRequest> {
  need(actor, "write", "open a pull request");
  const title = checkTitle(input.title);
  const body = checkBody(input.body ?? "");
  const baseRef = input.base ?? repo.default_branch;
  const head = await resolveHead(db, dataDir, repo, actor, input.head);
  const headRef = head.ref;
  if (headRef === baseRef && head.repoId === null) throw new ServiceError("invalid", "head and base must be different branches");
  const dir = repoDir(dataDir, repo);
  const tips = await branchTips(dir);
  const baseSha = tips.get(baseRef);
  if (!baseSha) throw new ServiceError("invalid", `base branch ${baseRef} not found`);
  if (head.repoId !== null) {
    // Fetch the fork's objects into this repo under a temp ref; it becomes refs/pull/<n>/head once n exists.
    const fork = getRepoById(db, head.repoId) as Repo;
    const res = await git(["fetch", "--quiet", "--force", repoDir(dataDir, fork), `${head.sha}:refs/buhtig/new-pr`], { cwd: dir });
    if (res.code !== 0) throw new ServiceError("invalid", `fetching head from the fork failed: ${res.stderr.trim()}`);
  }
  if ((await gb.countRevs(dir, `${baseSha}..${head.sha}`)) === 0) throw new ServiceError("invalid", `no commits between ${input.head} and ${baseRef}`);

  const created = db.transaction(() => {
    const dup = openDuplicate(db, repo, head.repoId, headRef, baseRef);
    if (dup) throw new ServiceError("conflict", `pull request #${dup.number} already exists for ${input.head} into ${baseRef}`);
    const n = nextNumber(db, repo.id);
    const issue = db
      .query<{ id: number }, [number, number, string, string, string]>("INSERT INTO issues (repo_id, number, kind, title, body, author_id) VALUES (?, ?, 'pull', ?, ?, ?) RETURNING id")
      .get(repo.id, n, title, body, actor.user.id) as { id: number };
    db.query("INSERT INTO pulls (issue_id, head_ref, base_ref, head_sha, base_sha, draft, head_repo_id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(issue.id, headRef, baseRef, head.sha, baseSha, input.draft ? 1 : 0, head.repoId);
    return { n, issueId: issue.id, headRepoId: head.repoId };
  })();
  const published = await git(["update-ref", `refs/pull/${created.n}/head`, head.sha], { cwd: dir });
  if (published.code !== 0) throw new ServiceError("conflict", "publishing the pull request head failed; try again");
  if (created.headRepoId !== null) {
    await git(["update-ref", "-d", "refs/buhtig/new-pr"], { cwd: dir }).catch(() => undefined);
  }
  indexIssueRow(db, created.issueId);
  const pr = await getPull(db, dataDir, repo, created.n);
  emitPull(repo, actor, created.n, "opened", pr);
  return pr;
}

export interface PullUpdate {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  /** Mark ready for review, or back to draft. */
  draft?: boolean;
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
  const changeDraft = input.draft !== undefined && input.draft !== (row.draft === 1);

  if (changeState && input.state === "open") {
    const tips = await branchTips(repoDir(dataDir, repo));
    if (!tips.has(row.head_ref) || !tips.has(row.base_ref)) throw new ServiceError("conflict", "the head or base branch no longer exists");
    if (openDuplicate(db, repo, row.head_repo_id, row.head_ref, row.base_ref, row.id)) throw new ServiceError("conflict", "another open pull request exists for these branches");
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
    if (changeDraft) {
      db.query("UPDATE pulls SET draft = ? WHERE issue_id = ?").run(input.draft ? 1 : 0, row.id);
      actions.push(input.draft ? "converted_to_draft" : "ready_for_review");
    }
    if (actions.length) db.query(`UPDATE issues SET updated_at = ${NOW} WHERE id = ?`).run(row.id);
  })();
  if (actions.length) indexIssueRow(db, row.id);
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
  const row = await syncPullHead(db, dataDir, repo, follow(db, pullRow(db, repo, number), await branchTips(dir)));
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
  // A submitted review answers the request (GitHub clears it).
  db.query("DELETE FROM pull_review_requests WHERE issue_id = ? AND user_id = ?").run(row.id, actor.user.id);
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
  const row = await syncPullHead(db, dataDir, repo, follow(db, pullRow(db, repo, number), await branchTips(dir)));
  if (row.merged) throw new ServiceError("conflict", "pull request is already merged");
  if (row.state !== "open") throw new ServiceError("conflict", "pull request is closed");
  if (row.draft) throw new ServiceError("conflict", "pull request is a draft: mark it ready for review first");
  if (input.sha && input.sha !== row.head_sha) throw new ServiceError("conflict", "head branch was modified; review the changes and try again");
  const tips = await branchTips(dir);
  // A cross-repo head lives in its fork (fetched here); only a same-repo head must exist as a branch.
  if ((row.head_repo_id === null && !tips.has(row.head_ref)) || !tips.has(row.base_ref)) throw new ServiceError("conflict", "the head or base branch no longer exists");
  if (await gm.isAncestor(dir, row.head_sha, row.base_sha)) throw new ServiceError("conflict", "there is nothing to merge: the base branch already contains the head");

  const required = requiredApprovals(db, repo.id, row.base_ref);
  const standingNow = standingRows(db, repo, row);
  const approvals = standingNow.filter((r) => r.state === "APPROVED").length;
  if (approvals < required) {
    throw new ServiceError("conflict", `branch ${row.base_ref} is protected: ${required} approving review${required === 1 ? "" : "s"} required, ${approvals} given`);
  }
  if (requiresCodeowners(db, repo.id, row.base_ref)) {
    const approvers = new Set(standingNow.filter((r) => r.state === "APPROVED" && r.author).map((r) => r.author as string));
    const blocked = await codeownersGate(db, dataDir, repo, row.base_sha, row.head_sha, approvers);
    if (blocked) throw new ServiceError("conflict", blocked);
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
  indexIssueRow(db, row.id);

  const pr = toPull(db, repo, pullRow(db, repo, number), null);
  emitPull(repo, actor, number, "closed", pr);
  await recordPush(ctx, { repo, pusher: actor.user, updates: [{ ref: `refs/heads/${row.base_ref}`, old: result.previous, new: result.sha }] });
  return { merged: true, sha: result.sha, method, message };
}
