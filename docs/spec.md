# bunhub — spec (v0.1)

Self-hostable git hosting for teams, shipped as one Bun binary. GitHub's core
(repos, orgs, teams, issues, pull requests, webhooks) over a JSON API and git
smart HTTP. The web UI is specified separately in `docs/ui-spec.md` (v0.2).

## Run it

```sh
bunhub serve [--port 7070] [--host 0.0.0.0] [--data ./bunhub-data]
bunhub admin create-user <username> --email <e> --password <p> [--admin]
bunhub admin create-token <username> [--name ci] [--expires 30d]   # prints the token once
```

- Port: `--port`, else `$PORT`, else 7070. If the port came from the default
  and is busy, try the next ports and log the real URL. An explicit port
  that is busy is an error.
- Data dir: `bunhub.db` (SQLite, WAL) and `repos/<owner>/<name>.git` (bare).
- Needs `git` >= 2.38 on PATH (checked at startup with a clear error).

## Model

- **Users**: username, email, password (argon2id via `Bun.password`),
  `is_admin`. Admins create users (CLI or API); no open sign-up.
- **Tokens**: personal access tokens, stored as SHA-256 hashes, optional
  expiry, revocable. API: `Authorization: Bearer <token>`. Git: HTTP basic
  auth, username + token (password also accepted for git).
- **Orgs**: members with role `owner` or `member`. Owners manage everything.
- **Teams**: inside an org; members; each team has a permission on specific
  org repos.
- **Repos**: owned by a user or an org. Visibility `private` (default),
  `internal` (any signed-in user reads), `public` (anonymous reads).
  Default branch `main`.
- **Permission** on a repo = max of: owner (admin), org owner (admin), team
  grants, direct collaborators. Levels `read < write < admin`. One pure
  function computes it; every route calls it. A repo the caller can't read
  is a 404, never a 403.
- **Issues and pull requests** share one number sequence per repo. Labels,
  assignees, comments, open/closed.
- **Pull requests**: head branch -> base branch in the same repo (no forks
  yet). Mergeability from `git merge-tree --write-tree`. Reviews: approve,
  request changes, comment. Merge methods: merge commit and squash, written
  with plumbing (`merge-tree`, `commit-tree`, `update-ref` with the expected
  old value) — no working tree.
- **Branch protection** (per branch name or glob): block force push, block
  deletion, require a pull request (direct pushes rejected), required
  approvals before merge. Enforced on push by a `pre-receive` hook that
  calls back into the running server.
- **Webhooks** (per repo): events `push`, `issues`, `issue_comment`,
  `pull_request`, `pull_request_review`. JSON body, `X-Bunhub-Event`,
  `X-Bunhub-Delivery`, `X-Bunhub-Signature-256: sha256=<hmac>`. Deliveries
  logged with status; retried with backoff; redeliver by id.

## API

JSON under `/api/v1`, GitHub-shaped where it costs nothing. Pagination with
`?page` / `?per_page` and a `Link` header. Errors: `{ "error": { "code",
"message" } }`.

- `/user`, `/user/tokens`, `/users/:name`, `/admin/users`
- `/orgs`, `/orgs/:org/members`, `/orgs/:org/teams`, `/teams/:id/{members,repos}`
- `/repos/:owner/:repo` (+ create under `/user/repos` and `/orgs/:org/repos`),
  `collaborators`, `branches`, `tags`, `commits`, `commits/:sha`,
  `tree/:ref/*path`, `raw/:ref/*path`, `compare/:base...:head`
- `issues`, `issues/:n/comments`, `labels`
- `pulls`, `pulls/:n/{files,reviews,comments,merge}`
- `branch-protections`, `hooks`, `hooks/:id/deliveries`
- `GET /healthz`

Git: `/:owner/:repo.git/info/refs`, `git-upload-pack`, `git-receive-pack`
(smart HTTP, protocol v2 passed through via `Git-Protocol`). A push to a
repo that doesn't exist is a 404 (create it through the API first).

## Build

- `bun build --compile` -> `dist/bunhub`. Migrations and everything else
  embedded; the binary runs with nothing beside it but git.
- Git is spawned with argument arrays (never a shell string) and an env that
  ignores the host's global/system git config.

## Done means

- `bunx tsc --noEmit` and `bun test` pass. Tests run real git against a
  server on port 0 in a temp dir; no network beyond localhost.
- `bun run build` produces `dist/bunhub`.
- `bun run e2e` drives the compiled binary: create admin and token, org,
  team, repo; push over HTTP; clone; open a PR; approve; merge; fetch and see
  main moved; a read-only member's push is rejected; a protected branch
  rejects a force push; a webhook receiver gets a signed `push` event.
- README: quick start, CLI, API table, what's not in v0.1.

## Not in v0.1

The web UI is specified separately in `docs/ui-spec.md` (v0.2).

SSH transport, forks, CI/Actions, LFS, email, OAuth/SSO, search.
