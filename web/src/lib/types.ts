// Response shapes of the buhtig JSON API (docs/spec.md); they mirror the server's services.

export type Permission = "none" | "read" | "write" | "admin";
export type Grant = "read" | "write" | "admin";
export type Visibility = "private" | "internal" | "public";
export type OrgRole = "owner" | "member";

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export interface User {
  /** Better Auth ids are opaque strings. */
  id: string;
  username: string;
  email: string;
  is_admin: boolean;
  banned?: boolean;
  created_at: string;
}

/** `GET /users/:name`: no email, no admin flag. */
export interface PublicUser {
  id: string;
  username: string;
  created_at: string;
}

export interface UserRef {
  /** Empty for a ghost: the user was deleted, their words stayed. */
  id: string;
  username: string;
}

export interface Token {
  id: number;
  user_id: string;
  name: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

/** Returned once, when a token is created. */
export interface NewToken extends Token {
  token: string;
}

export interface Org {
  id: string;
  name: string;
  description: string;
  created_at: string;
}

export interface OrgMember {
  username: string;
  user_id: string;
  role: OrgRole;
  created_at: string;
}

export interface Team {
  id: string;
  org_id: string;
  name: string;
  description: string;
  created_at: string;
}

export interface TeamMember {
  username: string;
  user_id: string;
  created_at: string;
}

export interface TeamRepoGrant {
  owner: string;
  name: string;
  repo_id: number;
  permission: Grant;
}

/** An org invitation: buhtig has no mail, so the invitee accepts it in the app. */
export interface Invitation {
  id: string;
  org: string;
  email: string;
  username: string | null;
  role: OrgRole;
  status: "pending" | "accepted" | "rejected" | "canceled";
  expires_at: string;
  created_at: string;
  inviter: string | null;
}

export interface Repo {
  id: number;
  owner: string;
  owner_type: "user" | "org";
  name: string;
  full_name: string;
  description: string;
  visibility: Visibility;
  default_branch: string;
  archived: boolean;
  fork: boolean;
  parent: string | null;
  forks_count: number;
  topics: string[];
  stargazers_count: number;
  starred: boolean;
  created_at: string;
  /** The caller's own level on this repo. */
  permission: Permission;
  /** The same grant ignoring an archive's read-only collapse (settings uses this). */
  raw_permission: Permission;
}

export interface ReleaseAsset {
  id: number;
  release_id: number;
  name: string;
  size: number;
  content_type: string;
  created_at: string;
  download_url: string;
}

export interface Release {
  id: number;
  tag_name: string;
  target_commitish: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
  published_at: string | null;
  creator: string | null;
  assets: ReleaseAsset[];
}

export interface Collaborator {
  username: string;
  user_id: string;
  permission: Grant;
  created_at: string;
}

export interface Branch {
  name: string;
  commit: { sha: string };
  default: boolean;
}

export interface Tag {
  name: string;
  commit: { sha: string };
  tag_sha: string | null;
  annotated: boolean;
}

export interface Person {
  name: string;
  email: string;
  date: string;
}

export interface Commit {
  sha: string;
  tree: string;
  parents: string[];
  author: Person;
  committer: Person;
  message: string;
}

export type FileStatus = "added" | "removed" | "modified" | "renamed" | "copied" | "changed";

export interface DiffFile {
  filename: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  changes: number;
  previous_filename?: string;
  binary?: boolean;
  /** Unified diff hunks; absent for binary files, pure renames and very large diffs. */
  patch?: string;
}

export interface DiffStats {
  additions: number;
  deletions: number;
  total: number;
}

export interface CommitDetail extends Commit {
  stats: DiffStats;
  files: DiffFile[];
}

export interface TreeEntry {
  name: string;
  path: string;
  type: string;
  mode: string;
  sha: string;
  size: number | null;
}

export type TreeResponse =
  | { ref: string; commit: string; path: string; type: "tree"; entries: TreeEntry[] }
  | { ref: string; commit: string; path: string; type: "blob" | "commit"; entry: TreeEntry };

export interface PathsResponse {
  ref: string;
  commit: string;
  truncated: boolean;
  paths: string[];
}

export interface Compare {
  base: string;
  head: string;
  base_commit: string;
  head_commit: string;
  merge_base_commit: string | null;
  status: "identical" | "ahead" | "behind" | "diverged";
  ahead_by: number;
  behind_by: number;
  total_commits: number;
  commits: Commit[];
  stats: DiffStats;
  files: DiffFile[];
}

export interface Label {
  id: number;
  name: string;
  color: string;
  description: string;
  created_at: string;
}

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

export type ProjectFieldType = "status" | "text" | "number" | "date" | "single_select" | "iteration";

export interface ProjectFieldOption {
  id: number;
  name: string;
  color: string;
  position: number;
  start_date: string | null;
  duration_days: number | null;
}

export interface ProjectField {
  id: number;
  name: string;
  type: ProjectFieldType;
  options: ProjectFieldOption[];
}

export interface ProjectView {
  id: number;
  name: string;
  layout: "board" | "table";
  group_by: number | null;
  visible_fields: number[];
  position: number;
}

export interface ProjectItemIssue {
  repo: string;
  number: number;
  kind: "issue" | "pull";
  title: string;
  state: "open" | "closed";
}

export type ProjectItemValue = { option_id?: number; text?: string; number?: number; date?: string } | null;

export interface ProjectItem {
  id: number;
  archived: boolean;
  issue: ProjectItemIssue | null;
  title: string;
  body: string;
  values: Record<number, ProjectItemValue>;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: number;
  owner: string;
  owner_type: "user" | "org" | "repo";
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

export interface Issue {
  number: number;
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

export type MergeMethod = "merge" | "squash";
export type MergeableState = "clean" | "conflict" | "unknown";
export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
export type ReviewState = "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";

export interface PullRequest extends Omit<Issue, "kind"> {
  head: { ref: string; sha: string; repo: string | null; label: string };
  base: { ref: string; sha: string };
  draft: boolean;
  merged: boolean;
  merged_at: string | null;
  merged_by: UserRef | null;
  merge_method: MergeMethod | null;
  merge_commit_sha: string | null;
  /** Usernames whose review is requested. */
  requested_reviewers: string[];
  approvals: number;
  changes_requested: number;
  /** Only on single-PR reads of open PRs. */
  mergeable?: boolean | null;
  mergeable_state?: MergeableState;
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

export interface MergeResult {
  merged: true;
  sha: string;
  method: MergeMethod;
  message: string;
}

export interface BranchProtection {
  id: number;
  pattern: string;
  block_force_push: boolean;
  block_deletion: boolean;
  require_pr: boolean;
  required_approvals: number;
  require_codeowners: boolean;
  created_at: string;
}

export type EventType = "push" | "issues" | "issue_comment" | "pull_request" | "pull_request_review";

/** The secret is never returned: only whether one is set. */
export interface Webhook {
  id: number;
  url: string;
  events: EventType[];
  active: boolean;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
}

export type DeliveryStatus = "pending" | "success" | "failed";

export interface Delivery {
  id: number;
  guid: string;
  event: string;
  action: string;
  status: DeliveryStatus;
  attempts: number;
  status_code: number | null;
  redelivery_of: number | null;
  created_at: string;
  completed_at: string | null;
}

export interface DeliveryAttempt {
  attempt: number;
  request_headers: Record<string, string>;
  status_code: number | null;
  response_snippet: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

export interface DeliveryDetail extends Delivery {
  payload: unknown;
  attempt_log: DeliveryAttempt[];
}
