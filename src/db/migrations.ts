/**
 * Migrations are TypeScript string constants so they are embedded in the compiled binary. Append only; never edit an applied one.
 *
 * v0.3 reset this list: identity (users, sessions, orgs, org members, teams, team members) moved to Better Auth's own
 * tables, which its migrator creates in the same database before these run. What is left here is buhtig's own data,
 * keyed by Better Auth's TEXT ids: `user(id)`, `organization(id)` and `team(id)`. There is no upgrade from v0.2.
 */
export interface Migration {
  id: number;
  name: string;
  sql: string;
}

const M001_SETTINGS = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const M002_TOKENS = `
CREATE TABLE tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX tokens_user_id ON tokens(user_id);
`;

const M003_REPOS = `
CREATE TABLE repos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id TEXT REFERENCES user(id) ON DELETE CASCADE,
  owner_org_id TEXT REFERENCES organization(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'internal', 'public')),
  default_branch TEXT NOT NULL DEFAULT 'main',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((owner_user_id IS NULL) <> (owner_org_id IS NULL))
);
CREATE UNIQUE INDEX repos_user_name ON repos(owner_user_id, name) WHERE owner_user_id IS NOT NULL;
CREATE UNIQUE INDEX repos_org_name ON repos(owner_org_id, name) WHERE owner_org_id IS NOT NULL;
`;

const M004_TEAM_REPOS = `
CREATE TABLE team_repos (
  team_id TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'write', 'admin')),
  PRIMARY KEY (team_id, repo_id)
);
CREATE INDEX team_repos_repo_id ON team_repos(repo_id);
`;

const M005_COLLABORATORS = `
CREATE TABLE collaborators (
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'write', 'admin')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (repo_id, user_id)
);
CREATE INDEX collaborators_user_id ON collaborators(user_id);
`;

/** Authors are nullable: deleting a user leaves their issues and comments behind, attributed to a ghost. */
const M006_ISSUES = `
CREATE TABLE issue_counters (
  repo_id INTEGER PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
  last_number INTEGER NOT NULL
);
CREATE TABLE issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'issue' CHECK (kind IN ('issue', 'pull')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (repo_id, number)
);
CREATE INDEX issues_repo_state ON issues(repo_id, kind, state);
CREATE TABLE labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT 'ededed',
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (repo_id, name)
);
CREATE TABLE issue_labels (
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (issue_id, label_id)
);
CREATE INDEX issue_labels_label_id ON issue_labels(label_id);
CREATE TABLE issue_assignees (
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  PRIMARY KEY (issue_id, user_id)
);
CREATE INDEX issue_assignees_user_id ON issue_assignees(user_id);
CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX comments_issue_id ON comments(issue_id);
`;

const M007_PULLS = `
CREATE TABLE pulls (
  issue_id INTEGER PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  head_ref TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  merged INTEGER NOT NULL DEFAULT 0,
  merged_at TEXT,
  merged_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  merge_method TEXT CHECK (merge_method IN ('merge', 'squash')),
  merge_commit_sha TEXT
);
CREATE TABLE pull_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN ('APPROVED', 'CHANGES_REQUESTED', 'COMMENTED')),
  body TEXT NOT NULL DEFAULT '',
  commit_sha TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX pull_reviews_issue_id ON pull_reviews(issue_id);
`;

const M008_BRANCH_PROTECTIONS = `
CREATE TABLE branch_protections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  block_force_push INTEGER NOT NULL DEFAULT 1,
  block_deletion INTEGER NOT NULL DEFAULT 1,
  require_pr INTEGER NOT NULL DEFAULT 0,
  required_approvals INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (repo_id, pattern)
);
`;

const M009_WEBHOOKS = `
CREATE TABLE webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL DEFAULT '',
  events TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX webhooks_repo_id ON webhooks(repo_id);
CREATE TABLE webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  guid TEXT NOT NULL UNIQUE,
  event TEXT NOT NULL,
  action TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed')),
  redelivery_of INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
CREATE INDEX webhook_deliveries_hook_id ON webhook_deliveries(hook_id, id);
CREATE TABLE webhook_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id INTEGER NOT NULL REFERENCES webhook_deliveries(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  request_headers TEXT NOT NULL,
  status_code INTEGER,
  response_snippet TEXT NOT NULL DEFAULT '',
  error TEXT,
  duration_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX webhook_attempts_delivery_id ON webhook_attempts(delivery_id, id);
`;

const M010_MIRRORS = `
CREATE TABLE remotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('github', 'buhtig', 'git')),
  base_url TEXT NOT NULL,
  token TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE mirrors (
  repo_id INTEGER PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
  remote_id INTEGER REFERENCES remotes(id) ON DELETE SET NULL,
  url TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'full' CHECK (mode IN ('full', 'minimal', 'proxy')),
  branch TEXT,
  interval_s INTEGER NOT NULL DEFAULT 900,
  ttl_s INTEGER NOT NULL DEFAULT 60,
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX mirrors_last_sync_at ON mirrors(last_sync_at);
`;

const M011_MIRROR_HYDRATION = `
ALTER TABLE mirrors ADD COLUMN hydrated_at TEXT;
`;


const M012_ACTIONS = `
CREATE TABLE workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  workflow_path TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  workflow_content TEXT NOT NULL,
  event TEXT NOT NULL,
  event_action TEXT,
  event_payload TEXT NOT NULL DEFAULT '{}',
  ref TEXT NOT NULL,
  head_branch TEXT,
  sha TEXT NOT NULL,
  actor_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  run_number INTEGER NOT NULL,
  run_attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'in_progress', 'completed')),
  conclusion TEXT CHECK (conclusion IN ('success', 'failure', 'cancelled', 'skipped', 'timed_out')),
  secrets_allowed INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  completed_at TEXT
);
CREATE INDEX workflow_runs_repo ON workflow_runs(repo_id, id DESC);
CREATE INDEX workflow_runs_status ON workflow_runs(status);

CREATE TABLE workflow_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  job_key TEXT NOT NULL,
  leg_id TEXT NOT NULL,
  name TEXT NOT NULL,
  matrix_json TEXT NOT NULL DEFAULT '{}',
  needs_json TEXT NOT NULL DEFAULT '[]',
  labels_json TEXT NOT NULL DEFAULT '[]',
  if_expr TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'in_progress', 'completed')),
  conclusion TEXT CHECK (conclusion IN ('success', 'failure', 'cancelled', 'skipped', 'timed_out')),
  runner_id INTEGER REFERENCES runners(id) ON DELETE SET NULL,
  runner_name TEXT,
  token_hash TEXT,
  lease_expires_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  steps_json TEXT NOT NULL DEFAULT '[]',
  outputs_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  completed_at TEXT,
  UNIQUE (run_id, leg_id)
);
CREATE INDEX workflow_jobs_run ON workflow_jobs(run_id, id);
CREATE INDEX workflow_jobs_queue ON workflow_jobs(status, id);
CREATE INDEX workflow_jobs_lease ON workflow_jobs(lease_expires_at) WHERE lease_expires_at IS NOT NULL;

CREATE TABLE workflow_logs (
  job_id INTEGER NOT NULL REFERENCES workflow_jobs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  stream TEXT NOT NULL DEFAULT 'stdout',
  line TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (job_id, seq)
);

CREATE TABLE runners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('instance', 'org', 'repo')),
  scope_id TEXT,
  name TEXT NOT NULL,
  labels_json TEXT NOT NULL DEFAULT '[]',
  token_hash TEXT NOT NULL UNIQUE,
  ephemeral INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline')),
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE runner_tokens (
  token_hash TEXT PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('instance', 'org', 'repo')),
  scope_id TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE actions_secrets (
  scope_type TEXT NOT NULL CHECK (scope_type IN ('org', 'repo')),
  scope_id TEXT NOT NULL,
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (scope_type, scope_id, name)
);

CREATE TABLE actions_variables (
  scope_type TEXT NOT NULL CHECK (scope_type IN ('org', 'repo')),
  scope_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (scope_type, scope_id, name)
);
`;

const M013_ACTIONS_STORAGE = `
CREATE TABLE actions_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  digest TEXT,
  finalized INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX actions_artifacts_run ON actions_artifacts(run_id);
CREATE UNIQUE INDEX actions_artifacts_name ON actions_artifacts(run_id, name);

CREATE TABLE actions_caches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  version TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  finalized INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX actions_caches_entry ON actions_caches(repo_id, scope, key, version);
CREATE INDEX actions_caches_lookup ON actions_caches(repo_id, key);
`;


const M014_REUSABLE_AND_CONCURRENCY = `
ALTER TABLE workflow_jobs ADD COLUMN parent_key TEXT;
ALTER TABLE workflow_jobs ADD COLUMN workflow_content TEXT;
ALTER TABLE workflow_jobs ADD COLUMN workflow_path TEXT;
ALTER TABLE workflow_jobs ADD COLUMN exec_job_key TEXT;
ALTER TABLE workflow_jobs ADD COLUMN exec_leg_id TEXT;
ALTER TABLE workflow_jobs ADD COLUMN inputs_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE workflow_jobs ADD COLUMN secrets_json TEXT;
ALTER TABLE workflow_jobs ADD COLUMN call_outputs_json TEXT;
ALTER TABLE workflow_jobs ADD COLUMN concurrency_group TEXT;
ALTER TABLE workflow_jobs ADD COLUMN cancel_in_progress INTEGER NOT NULL DEFAULT 0;
CREATE INDEX workflow_jobs_parent ON workflow_jobs(run_id, parent_key);
CREATE INDEX workflow_jobs_concurrency ON workflow_jobs(concurrency_group) WHERE concurrency_group IS NOT NULL;

ALTER TABLE workflow_runs ADD COLUMN concurrency_group TEXT;
ALTER TABLE workflow_runs ADD COLUMN cancel_in_progress INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workflow_runs ADD COLUMN inputs_json TEXT NOT NULL DEFAULT '{}';
CREATE INDEX workflow_runs_concurrency ON workflow_runs(repo_id, concurrency_group) WHERE concurrency_group IS NOT NULL;
`;

export const migrations: Migration[] = [
  { id: 1, name: "settings", sql: M001_SETTINGS },
  { id: 2, name: "tokens", sql: M002_TOKENS },
  { id: 3, name: "repos", sql: M003_REPOS },
  { id: 4, name: "team_repos", sql: M004_TEAM_REPOS },
  { id: 5, name: "collaborators", sql: M005_COLLABORATORS },
  { id: 6, name: "issues", sql: M006_ISSUES },
  { id: 7, name: "pulls", sql: M007_PULLS },
  { id: 8, name: "branch_protections", sql: M008_BRANCH_PROTECTIONS },
  { id: 9, name: "webhooks", sql: M009_WEBHOOKS },
  { id: 10, name: "mirrors", sql: M010_MIRRORS },
  { id: 11, name: "mirror_hydration", sql: M011_MIRROR_HYDRATION },
  { id: 12, name: "actions", sql: M012_ACTIONS },
  { id: 13, name: "actions_storage", sql: M013_ACTIONS_STORAGE },
  { id: 14, name: "reusable_and_concurrency", sql: M014_REUSABLE_AND_CONCURRENCY },
];
