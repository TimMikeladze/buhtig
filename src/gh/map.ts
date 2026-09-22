/** Maps GitHub API payloads into the shapes the buhtig UI expects (web/src/lib/types.ts). */

// ---- GitHub payload fragments (only the fields we read) ----

interface GhUser {
  id: number;
  login: string;
  email?: string | null;
  created_at?: string;
}

interface GhRepo {
  id: number;
  name: string;
  full_name: string;
  description?: string | null;
  private?: boolean;
  visibility?: string;
  default_branch?: string | null;
  created_at?: string;
  owner: { login: string; type?: string };
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
  archived?: boolean;
  topics?: string[];
  fork?: boolean;
  parent?: { full_name: string } | null;
  forks_count?: number;
  stargazers_count?: number;
}

interface GhPerson {
  name?: string | null;
  email?: string | null;
  date?: string | null;
}

interface GhCommitInfo {
  message?: string | null;
  tree?: { sha?: string | null } | null;
  author?: GhPerson | null;
  committer?: GhPerson | null;
}

export interface GhCommitListItem {
  sha: string;
  commit?: GhCommitInfo | null;
  parents?: { sha: string }[];
}

export interface GhCommitDetail extends GhCommitListItem {
  stats?: { additions?: number; deletions?: number; total?: number } | null;
  files?: GhDiffFile[] | null;
}

export interface GhDiffFile {
  filename?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  changes?: number;
  previous_filename?: string;
  patch?: string;
}

interface GhLabel {
  id?: number;
  name?: string;
  color?: string;
  description?: string | null;
}

interface GhIssue {
  number?: number;
  title?: string;
  body?: string | null;
  state?: string;
  user?: GhUser | null;
  labels?: GhLabel[];
  assignees?: GhUser[] | null;
  comments?: number;
  closed_at?: string | null;
  created_at?: string;
  updated_at?: string;
  pull_request?: unknown;
  milestone?: {
    number: number;
    title: string;
    description?: string | null;
    due_on?: string | null;
    state?: string;
    open_issues?: number;
    closed_issues?: number;
    created_at?: string;
  } | null;
}

interface GhComment {
  id?: number;
  body?: string | null;
  user?: GhUser | null;
  created_at?: string;
  updated_at?: string;
}

export interface GhPull extends GhIssue {
  head?: { ref?: string; sha?: string; repo?: { full_name?: string; owner?: { login?: string } | null } | null };
  base?: { ref?: string; sha?: string; repo?: { full_name?: string } | null };
  draft?: boolean;
  requested_reviewers?: GhUser[] | null;
  merged?: boolean;
  merged_at?: string | null;
  merged_by?: GhUser | null;
  merge_commit_sha?: string | null;
  mergeable?: boolean | null;
  mergeable_state?: string;
}

export interface GhReview {
  id?: number;
  user?: GhUser | null;
  state?: string;
  body?: string | null;
  commit_id?: string;
  submitted_at?: string;
}

export interface GhTreeEntry {
  name?: string;
  path?: string;
  type?: string;
  sha?: string;
  size?: number;
}

// ---- mapped output (buhtig shapes) ----

export interface MappedPerson {
  name: string;
  email: string;
  date: string;
}

export interface MappedCommit {
  sha: string;
  tree: string;
  parents: string[];
  author: MappedPerson;
  committer: MappedPerson;
  message: string;
}

export interface MappedDiffFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  previous_filename?: string;
  binary?: boolean;
  patch?: string;
}

export function mapUser(u: GhUser) {
  return { id: String(u.id), username: u.login, email: u.email ?? "", is_admin: false, created_at: u.created_at ?? "" };
}

export function mapPublicUser(u: GhUser) {
  return { id: String(u.id), username: u.login, created_at: u.created_at ?? "" };
}

export function mapUserRef(u: GhUser | null | undefined) {
  return u ? { id: String(u.id), username: u.login } : { id: "", username: "" };
}

export function mapRepo(r: GhRepo) {
  const p = r.permissions ?? {};
  const permission = p.admin ? "admin" : p.maintain || p.push ? "write" : "read";
  return {
    id: r.id,
    owner: r.owner?.login ?? "",
    owner_type: r.owner?.type === "Organization" ? ("org" as const) : ("user" as const),
    name: r.name,
    full_name: r.full_name,
    description: r.description ?? "",
    visibility: (r.visibility === "internal" || r.visibility === "private" ? r.visibility : "public") as "internal" | "private" | "public",
    default_branch: r.default_branch ?? "",
    archived: r.archived === true,
    fork: r.fork === true,
    parent: r.parent?.full_name ?? null,
    forks_count: r.forks_count ?? 0,
    topics: r.topics ?? [],
    stargazers_count: r.stargazers_count ?? 0,
    // gh mode never learns whether the token's user starred the repo without another API round-trip; the star button still works.
    starred: false,
    created_at: r.created_at ?? "",
    permission,
    raw_permission: permission,
  };
}

export function mapOrg(o: { id?: number; login?: string; description?: string | null; created_at?: string }) {
  return { id: String(o.id ?? ""), name: o.login ?? "", description: o.description ?? "", created_at: o.created_at ?? "" };
}

export function mapOrgMember(m: GhUser) {
  return { username: m.login, user_id: String(m.id), role: "member" as const, created_at: "" };
}

export function mapBranch(b: { name?: string; commit?: { sha?: string } | null }, defaultBranch: string) {
  return { name: b.name ?? "", commit: { sha: b.commit?.sha ?? "" }, default: b.name === defaultBranch };
}

export function mapTag(t: { name?: string; commit?: { sha?: string } | null }) {
  return { name: t.name ?? "", commit: { sha: t.commit?.sha ?? "" }, tag_sha: null, annotated: false };
}

function person(p: GhPerson | null | undefined, fallback: GhPerson | null | undefined): MappedPerson {
  const s = p ?? fallback;
  return { name: s?.name ?? "", email: s?.email ?? "", date: s?.date ?? "" };
}

export function mapCommit(c: GhCommitListItem): MappedCommit {
  const info = c.commit ?? {};
  return {
    sha: c.sha,
    tree: info.tree?.sha ?? "",
    parents: (c.parents ?? []).map((p) => p.sha),
    author: person(info.author, info.committer),
    committer: person(info.committer, info.author),
    message: info.message ?? "",
  };
}

export function mapFile(f: GhDiffFile): MappedDiffFile {
  const status = ["added", "removed", "modified", "renamed", "copied", "changed"].includes(f.status ?? "") ? f.status! : "changed";
  const out: MappedDiffFile = {
    filename: f.filename ?? "",
    status,
    additions: f.additions ?? 0,
    deletions: f.deletions ?? 0,
    changes: f.changes ?? 0,
  };
  if (f.previous_filename) out.previous_filename = f.previous_filename;
  if (!f.patch) out.binary = true;
  else out.patch = f.patch;
  return out;
}

export function statsOf(files: MappedDiffFile[]) {
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  return { additions, deletions, total: additions + deletions };
}

export function mapCommitDetail(c: GhCommitDetail) {
  const files = (c.files ?? []).map(mapFile);
  return { ...mapCommit(c), stats: c.stats ? { additions: c.stats.additions ?? 0, deletions: c.stats.deletions ?? 0, total: c.stats.total ?? 0 } : statsOf(files), files };
}

export function mapLabel(l: GhLabel) {
  return { id: l.id ?? 0, name: l.name ?? "", color: l.color ?? "ededed", description: l.description ?? "", created_at: "" };
}

export function mapIssue(i: GhIssue) {
  return {
    number: i.number ?? 0,
    kind: (i.pull_request ? "pull" : "issue") as "pull" | "issue",
    title: i.title ?? "",
    body: i.body ?? "",
    state: (i.state === "closed" ? "closed" : "open") as "open" | "closed",
    user: mapUserRef(i.user),
    labels: (i.labels ?? []).map(mapLabel),
    assignees: (i.assignees ?? []).map(mapUserRef),
    milestone: i.milestone
      ? {
          number: i.milestone.number ?? 0,
          title: i.milestone.title ?? "",
          description: i.milestone.description ?? "",
          due_on: i.milestone.due_on ?? null,
          state: (i.milestone.state === "closed" ? "closed" : "open") as "open" | "closed",
          open_issues: i.milestone.open_issues ?? 0,
          closed_issues: i.milestone.closed_issues ?? 0,
          created_at: i.milestone.created_at ?? "",
          closed_at: null,
          creator: null,
        }
      : null,
    comments: i.comments ?? 0,
    closed_at: i.closed_at ?? null,
    created_at: i.created_at ?? "",
    updated_at: i.updated_at ?? "",
  };
}

export function mapComment(cm: GhComment, issueNumber: number) {
  return {
    id: cm.id ?? 0,
    issue_number: issueNumber,
    body: cm.body ?? "",
    user: mapUserRef(cm.user),
    created_at: cm.created_at ?? "",
    updated_at: cm.updated_at ?? "",
  };
}

export function mapReview(r: GhReview, pullNumber: number) {
  const state = r.state === "APPROVED" ? "APPROVED" : r.state === "CHANGES_REQUESTED" ? "CHANGES_REQUESTED" : "COMMENTED";
  return { id: r.id ?? 0, pull_number: pullNumber, user: mapUserRef(r.user), state, body: r.body ?? "", commit_sha: r.commit_id ?? "", submitted_at: r.submitted_at ?? "" };
}

export function mapPull(p: GhPull, counts?: { approvals: number; changes_requested: number }) {
  const mergeable = p.mergeable;
  const headRepo = p.head?.repo?.full_name ?? null;
  const headOwner = p.head?.repo?.owner?.login ?? null;
  return {
    ...mapIssue(p),
    head: {
      ref: p.head?.ref ?? "",
      sha: p.head?.sha ?? "",
      repo: headRepo,
      // GitHub's label for a cross-repo head is `owner:branch`; locally it is just the branch.
      label: headOwner ? `${headOwner}:${p.head?.ref ?? ""}` : (p.head?.ref ?? ""),
    },
    base: { ref: p.base?.ref ?? "", sha: p.base?.sha ?? "" },
    requested_reviewers: (p.requested_reviewers ?? []).map((u) => u.login).filter(Boolean),
    draft: p.draft === true,
    merged: p.merged ?? false,
    merged_at: p.merged_at ?? null,
    merged_by: p.merged_by ? mapUserRef(p.merged_by) : null,
    merge_method: null,
    merge_commit_sha: p.merge_commit_sha ?? null,
    approvals: counts?.approvals ?? 0,
    changes_requested: counts?.changes_requested ?? 0,
    mergeable: mergeable ?? null,
    mergeable_state: mergeable === true ? ("clean" as const) : mergeable === false ? ("conflict" as const) : ("unknown" as const),
  };
}

/** Contents-API `type` -> git object type, and a matching mode so the UI's entry shape holds. */
export function mapTreeEntry(e: GhTreeEntry) {
  const type = e.type === "dir" ? "tree" : e.type === "submodule" ? "commit" : "blob";
  const mode = e.type === "dir" ? "040000" : e.type === "submodule" ? "160000" : e.type === "symlink" ? "120000" : "100644";
  return { name: e.name ?? "", path: e.path ?? "", type, mode, sha: e.sha ?? "", size: e.type === "dir" || e.type === "submodule" ? null : (e.size ?? 0) };
}
