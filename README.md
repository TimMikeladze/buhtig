# buhtig

Self-hostable git hosting for teams, shipped as **one Bun binary**. It has GitHub's core: repos, orgs (members, roles, invitations and teams), issues, pull requests, branch protection and webhooks. You reach it through a web UI (built into the binary), a JSON API at `/api/v1` and git smart HTTP.

Identity — users, passwords, sessions, roles, orgs and teams — is [Better Auth](https://better-auth.com) running inside the same binary, at `/api/auth`. See `docs/auth-spec.md`.

All you need on the server is the `buhtig` file and `git` (2.38 or newer) on `PATH`. Git is checked at startup.

## Quick start

Build the binary (needs [Bun](https://bun.sh) 1.4+):

```sh
bun install
bun run build          # -> dist/buhtig (bun build --compile --minify)
```

Create the first admin and a token, then serve:

```sh
$ ./dist/buhtig admin create-user alice --email alice@example.com --password 'correct-horse-battery' --admin --data ./buhtig-data
created admin user alice (id 1)

$ TOKEN=$(./dist/buhtig admin create-token alice --name laptop --expires 30d --data ./buhtig-data)
created token "laptop" for alice, expires 2026-10-19T06:25:27.615Z
this is the only time the token is shown:

$ ./dist/buhtig serve --data ./buhtig-data
buhtig listening on http://127.0.0.1:7070 (data: /path/to/buhtig-data)
```

`create-token` prints the token alone on stdout (the notes go to stderr), so `TOKEN=$(...)` captures just the token. Only its SHA-256 hash is stored, so it cannot be shown again.

Create an org and a repo through the API, push, open a pull request and clone:

```sh
$ curl -s -H "Authorization: Bearer $TOKEN" localhost:7070/api/v1/user
{"id":1,"username":"alice","email":"alice@example.com","is_admin":true,"created_at":"2026-09-19T06:25:27.588Z"}

$ curl -s -H "Authorization: Bearer $TOKEN" -X POST -H 'content-type: application/json' \
    -d '{"name":"acme"}' localhost:7070/api/v1/orgs
{"id":1,"name":"acme","description":"","created_at":"2026-09-19T06:25:28.765Z"}

$ curl -s -H "Authorization: Bearer $TOKEN" -X POST -H 'content-type: application/json' \
    -d '{"name":"hello"}' localhost:7070/api/v1/orgs/acme/repos
{"id":1,"owner":"acme","owner_type":"org","name":"hello","full_name":"acme/hello","description":"","visibility":"private","default_branch":"main","created_at":"2026-09-19T06:25:28.774Z","permission":"admin"}

$ git push http://alice:$TOKEN@localhost:7070/acme/hello.git main
$ git clone http://alice:$TOKEN@localhost:7070/acme/hello.git

$ curl -s -H "Authorization: Bearer $TOKEN" localhost:7070/api/v1/repos/acme/hello/branches
[{"name":"main","commit":{"sha":"370fcba218b6a9b5461fa3580cc344a889d46de8"},"default":true}]

$ git push http://alice:$TOKEN@localhost:7070/acme/hello.git feature
$ curl -s -H "Authorization: Bearer $TOKEN" -X POST -H 'content-type: application/json' \
    -d '{"title":"More","head":"feature"}' localhost:7070/api/v1/repos/acme/hello/pulls
{"number":1,"title":"More","body":"","state":"open","user":{"id":1,"username":"alice"},"labels":[],"assignees":[],"comments":0,"closed_at":null,"created_at":"2026-09-19T06:25:29.398Z","updated_at":"2026-09-19T06:25:29.398Z","head":{"ref":"feature","sha":"c7c1fa66391429668a5ef8849ae92f021ba328b7"},"base":{"ref":"main","sha":"370fcba218b6a9b5461fa3580cc344a889d46de8"},"merged":false,"merged_at":null,"merged_by":null,"merge_method":null,"merge_commit_sha":null,"approvals":0,"changes_requested":0,"mergeable":true,"mergeable_state":"clean"}
```

A repo has to exist (created through the API) before you can push to it; pushing to a missing repo is a 404. A repo the caller cannot read also answers 404, never 403. Prefer a git credential helper over putting the token in the URL. For git, use HTTP basic auth with your real username and a token as the password (your account password also works for git).

## Web UI

`buhtig serve` serves the UI from the same port as the API and git, so a browser at `http://127.0.0.1:7070` gets the app after `bun run build`. The UI is Vite, React 19, TanStack Router and Query, and shadcn/ui on Tailwind v4, with light and dark mode (system default plus a toggle), Geist type self-hosted from the binary, and a command palette (`⌘K` / `Ctrl-K`, or `/`) for jumping to repos, pages and search. Its files are embedded in `dist/buhtig`; nothing sits next to the binary but `git`. Every screen talks to `/api/v1` only. The spec is `docs/ui-spec.md`; the visual design is `docs/ui-v2-spec.md`.

Screens:

| Area | Paths |
| --- | --- |
| Account | `/login`, `/` (your repos, orgs, open PRs and issues), `/new`, `/orgs/new`, `/settings/account` (password, sessions), `/settings/tokens`, `/invitations`, `/admin/users` |
| Users and orgs | `/:owner`, `/orgs/:org/people` (owners invite from here), `/orgs/:org/teams`, `/orgs/:org/teams/:id`, `/orgs/:org/settings` |
| Code | `/:o/:r`, `/:o/:r/tree/:ref/*`, `/:o/:r/blob/:ref/*` (highlighted, line numbers, selectable lines, file tree, raw link), `/:o/:r/commits/:ref`, `/:o/:r/commit/:sha`, `/:o/:r/branches`, `/:o/:r/tags` |
| Issues | `/:o/:r/issues` (label, assignee and milestone filters), `/issues/new`, `/issues/:n`, `/:o/:r/labels`, `/:o/:r/milestones` (progress, due dates, edit, close) |
| Projects | `/orgs/:org/projects`, `/:o/:r/projects` (list, create), `/projects/:id` — kanban board with drag-and-drop between status columns, table view with inline custom-field editing, draft and issue items, field/option management |
| Pull requests | `/:o/:r/compare/:base...:head` (draft checkbox), `/pulls`, `/pull/:n` (reviews, ready-for-review / convert-to-draft, mergeability, merge or squash), `/pull/:n/commits`, `/pull/:n/files` |
| Releases, search | `/:o/:r/releases` (publish, draft, pre-release, asset upload and download), `/search?q=` — universal FTS search across code, issues, repos and people, with GitHub's qualifiers and GitHub.com results when a remote is configured |
| Actions | `/:o/:r/actions` (runs, filtered by workflow, **Run workflow** for `workflow_dispatch`), `/:o/:r/actions/:runId` (jobs, steps and a log that follows a running job; re-run and cancel) |
| Repo settings | `/:o/:r/settings`, `/settings/access`, `/settings/branches`, `/settings/hooks`, `/settings/hooks/:id` (deliveries, redeliver) |

Controls follow permission: write and admin actions are hidden from readers, and the server still decides. A repo you cannot read is a 404 page.

### Demo mode

```sh
bun run demo           # runs ./dist/buhtig demo (builds first if dist/buhtig is missing); honours $PORT
./dist/buhtig demo --port 7070
```

```
buhtig demo on http://127.0.0.1:7070: seeded sample data in /tmp/buhtig-demo-XXXXXX, page loads are signed in as "demo".
This is a demo: the data is deleted when it stops. Ctrl-C to stop.
```

`demo` seeds a temp data dir and serves it on `127.0.0.1` only: admin `demo`, users `ana` and `ben` (all with password `demo-password`), org `acme` with a team, the public repo `acme/hello` (history on `main`, branches `feature/greeting` and `fix/typo`, tag `v0.1.0`, an issue, PRs #2 and #3, protection on `main`, a webhook with a delivery) and the private repo `demo/notes`. Page loads without a session, other than `/login`, are signed in as `demo`. The data is deleted on exit. `bun run demo` reuses an existing `dist/buhtig`, so run `bun run build` after code changes.

### Dev loop

`bun run dev` runs the server from source on a free port and Vite with a proxy for `/api` and git paths, then prints Vite's URL. Sign in with a user made by `admin create-user` against the same `--data` dir. `bun run build:web` builds `web/dist` alone. From source, `serve` serves `web/dist` when it exists and otherwise a page telling you to run it.

### Accounts, sessions and CSRF

Better Auth handles sign-in, sessions, passwords and linked accounts at `/api/auth`. User and organization administration use `/api/v1`; raw Better Auth organization/admin mutations are rejected so they cannot bypass namespace and repository lifecycle rules. Usernames and display usernames cannot be changed through profile updates.

- **Sign in** with `POST /api/auth/sign-in/username` `{username, password}`. It sets `buhtig.session_token` (`__Secure-buhtig.session_token` when secure): `HttpOnly`, `SameSite=Lax`, `Path=/`, 30-day expiry, stored hashed. Sessions require HTTPS when `BUHTIG_TRUST_PROXY=1` or `NODE_ENV=production`; Docker and Fly set `NODE_ENV=production`. Development (`BUHTIG_DEV=1`) and demo mode keep HTTP cookies so local sign-in works. `POST /api/auth/sign-out` ends the session, and `GET /api/auth/get-session` returns the session or `200 null` when signed out (never a 401, so `/login` logs no console error).
- **Change your own password**: `POST /api/auth/change-password` with `revokeOtherSessions: true`. **See and revoke sessions**: `GET /api/auth/list-sessions`, `POST /api/auth/revoke-session`, `POST /api/auth/revoke-other-sessions`. Both are on `/settings/account`.
- **Sign in with GitHub** when the operator configured it: `POST /api/auth/sign-in/social` `{provider: "github"}`, callback `/api/auth/callback/github`, and a **Continue with GitHub** button on `/login`. `GET /api/v1/auth/providers` says which methods this instance offers. See *Sign in with GitHub* below.
- Passwords are scrypt-hashed by Better Auth, minimum 8 characters. **There is no sign-up**: `/api/auth/sign-up/*` answers `EMAIL_PASSWORD_SIGN_UP_DISABLED`, and the only ways to make a user are `buhtig admin create-user` and an admin calling `POST /api/v1/admin/users`. Nobody can register on a public instance.
- The `/api/v1` API accepts a Bearer token **or** the session cookie. Git endpoints never take the cookie.
- **CSRF**: a cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` to `/api/v1` must carry an `Origin` equal to the request's own origin (or `Sec-Fetch-Site: same-origin`), else `403 {"error":{"code":"csrf",...}}`. Bearer requests are unaffected. Better Auth applies the same same-origin rule to its own routes — except in dev (`BUHTIG_DEV=1`, which `bun run dev` sets), where any origin is trusted so Vite can run on its own port.
- **Rate limits**: every `/api/auth` route is limited (100/minute per IP, sign-in 10 per 15 minutes), and `/api/v1` writes are limited to 120/minute per caller with `Retry-After`. Git discovery and RPC share a password-check limiter: 10 failed attempts per account and 100 per IP in 15 minutes, checked before hashing. Successful Git password checks refund their reservations; token authentication remains available. Client IPs come from the socket unless `BUHTIG_TRUST_PROXY=1`, in which case `X-Forwarded-For` is believed.
- **Auth secret**: `$BUHTIG_AUTH_SECRET`, else one generated on first start and kept in the database. Changing it signs everyone out.
- Reserved names: users and orgs cannot be named `api`, `admin`, `login`, `logout`, `new`, `orgs`, `settings`, `assets`, `internal`, `healthz`, `explore` or `dashboard`.

### Sign in with GitHub

Off unless you register a GitHub OAuth app and set both `BUHTIG_GITHUB_CLIENT_ID` and `BUHTIG_GITHUB_CLIENT_SECRET`; one without the other is a startup error. The **Authorization callback URL** to register is `<your origin>/api/auth/callback/github` — behind a TLS proxy that needs `BUHTIG_TRUST_PROXY=1`, or buhtig builds the redirect from the plain HTTP the proxy forwards and GitHub rejects it.

Because buhtig has no sign-up, a first GitHub login has to be permitted explicitly. `BUHTIG_GITHUB_SIGNUP` picks how:

| Value | Who gets in |
| --- | --- |
| `off` (default) | Only an existing user: one who linked GitHub on `/settings/account`, or whose email equals the GitHub account's verified primary email. Anyone else is bounced to `/login?error=signup_disabled`. |
| `invite` | The above, plus anyone whose GitHub email has a pending org invitation — the invite an owner already sent is the account request. |
| `open` | Anyone who passes `BUHTIG_GITHUB_LOGINS`. With no allowlist this means anyone with a GitHub account, which is rarely what a private instance wants. |

`BUHTIG_GITHUB_LOGINS` is a comma-separated allowlist of GitHub logins, checked on **every** GitHub sign-in, so removing a name locks that person out at once. `BUHTIG_GITHUB_ADMIN_LOGINS` lists logins that become buhtig admins when their account is created.

A new user's buhtig username comes from the GitHub login: lowercased, characters outside `a-z0-9-_` dropped, and suffixed `-2`, `-3`, … if it is reserved or taken. The GitHub login is kept on the user row either way. A GitHub-only user has no password, so git over HTTPS needs a token from `/settings/tokens`.

Link and unlink GitHub on **Settings → Account**. Linking matches on email, and Better Auth refuses to unlink the only way into an account. `docs/github-oauth-spec.md` has the design.

### Untrusted content

Repo files, READMEs, issues and PR text render on the session's origin. The raw endpoint (`/api/v1/repos/:o/:r/raw/...`) never serves HTML or SVG: text is `text/plain`, png/jpeg/gif/webp are themselves, everything else is `application/octet-stream`, always with `nosniff` and `Content-Security-Policy: sandbox`. Markdown has raw HTML off and drops unsafe URLs. UI responses carry a CSP (`default-src 'self'`, `frame-ancestors 'none'`), `nosniff` and `Referrer-Policy: same-origin`. Files and diffs render through `@pierre/diffs` (Shiki) in a shadow root, with grammars loaded lazily; the file tree is `@pierre/trees`.

### Not in v0.3

Search, notifications, email, editing files in the browser, line comments on diffs, forks, SSH, OAuth/SSO, CI, LFS, an audit log.

## CLI

```
buhtig serve [--port 7070] [--host 0.0.0.0] [--data ./buhtig-data]
buhtig admin create-user <username> --email <e> --password <p> [--admin] [--data <dir>]
buhtig admin create-token <username> [--name ci] [--expires 30d] [--data <dir>]
buhtig admin set-password <username> --password <p>   (also signs them out everywhere)
buhtig admin set-admin <username> [--off]
buhtig admin set-banned <username> [--off] [--reason <why>]
buhtig admin list-users
buhtig admin delete-user <username>                   (also deletes the repos they own)
buhtig admin backup <file.db>
buhtig mirror add <owner>/<name> --from <url> [--mode full|minimal|proxy] [--token <t>]
buhtig mirror list
buhtig mirror sync [<owner>/<name>]                   (no target: every mirror whose interval elapsed)
buhtig mirror remove <owner>/<name>                   (keeps the repo; it becomes writable)
buhtig actions list [--dir .]                         (workflows, their events and their jobs)
buhtig actions validate [--dir .]                     (parse and validate; exits 1 on any error)
buhtig actions run [--dir .] [--workflow ci.yml] [--job build] [--event push]
                   [--ref refs/heads/main] [--secret K=V] [--var K=V] [--env K=V]
buhtig runner --url <u> --registration-token <t> [--name ci-1] [--labels linux,ubuntu-latest]
buhtig runner --url <u> --token <t> [--backend docker|host] [--image label=image]
              [--writable-root] [--unsafe-host] [--jobs 1] [--once] [--data ./buhtig-runner]
buhtig demo [--port 7070]      (seeded sample data on 127.0.0.1, signed in as "demo")
buhtig gh [--port 7070] [--token <gh-token>]   (the UI served live from api.github.com; 127.0.0.1 only)
buhtig hook pre-receive        (internal: run by git)
buhtig --version
```

- `serve` starts the HTTP server. It stops cleanly on SIGINT/SIGTERM.
- Every `admin` subcommand works directly on the data dir, so no server needs to be running. Passwords are hashed by Better Auth (scrypt).
- `admin delete-user` deletes the user, their sessions, their tokens and the repos they own. What they wrote in other people's repos stays, attributed to a ghost.
- `admin backup` opens the source database read-only and copies it with SQLite's `VACUUM INTO`, safe while the server runs. It does not run schema, identity or repository storage migrations.
- `--expires` takes durations like `30d`. Without it the token never expires. Tokens can be revoked with `DELETE /api/v1/user/tokens/:id`.
- Every `mirror` subcommand also works directly on the data dir. `mirror add` creates the repo if it is missing and does the first sync in the foreground, so the command finishing means the replica is there (see Mirrors and federation).
- Every `actions` subcommand reads `.github/workflows` from a working tree and needs no server and no data dir (see Actions).
- `runner` drains the queue of a running server. With `--registration-token` it registers and prints the runner token; with `--token` it runs. It holds no state: killing it costs the one job it held, which is queued again when its lease expires (see Actions).
- `demo` seeds a temp data dir and serves it on `127.0.0.1` (see Web UI).
- `gh` serves the UI with every `/api/v1` call answered live from `api.github.com` using your token (`--token`, `$GH_TOKEN`, `$GITHUB_TOKEN` or `gh auth token`) — no database, no sign-in. It binds loopback and validates the listener's Host and port. Browser requests must use the same origin; cross-site requests and form-compatible mutation bodies are rejected before GitHub is contacted. Writes with a body require `Content-Type: application/json`; CLI JSON requests need no Origin. Non-loopback binding requires `BUHTIG_UNSAFE_GH_REMOTE=1` and an explicit `--host` matching the URL clients use. Wildcard binds accept local aliases but do not infer LAN addresses or domain names (see docs/gh-mode-spec.md).
- `hook pre-receive` is run by git inside each repo on push. It calls back into the running server to enforce branch protection. It works from source (`bun src/cli.ts hook pre-receive`) and from the compiled binary.

## Configuration

| Setting | Source, in order | Default |
| --- | --- | --- |
| Port | `--port`, else `$PORT` | `7070` |
| Host | `--host` | `0.0.0.0` |
| Data dir | `--data`, else `$BUHTIG_DATA` | `./buhtig-data` |
| Auth secret | `$BUHTIG_AUTH_SECRET` | generated once, kept in the database |
| Behind a proxy | `$BUHTIG_TRUST_PROXY=1` | off; on, `X-Forwarded-For` keys rate limits and `X-Forwarded-Proto`/`-Host` give the origin the browser used |
| Mirroring | `$BUHTIG_MIRRORS=off` | on |
| Actions | `$BUHTIG_ACTIONS=off` | on |
| Actions secret key | `$BUHTIG_SECRET_KEY` | generated once, kept in the database (with a warning) |
| Remote token key | `$BUHTIG_SECRET_KEY` (shared with Actions secrets) | remote credentials are sealed the same way |
| Federation | `$BUHTIG_FEDERATION=off` | on |
| GitHub sign-in | `$BUHTIG_GITHUB_CLIENT_ID` + `$BUHTIG_GITHUB_CLIENT_SECRET` | off; both or neither |
| GitHub first-login policy | `$BUHTIG_GITHUB_SIGNUP` = `off`, `invite` or `open` | `off` |
| GitHub allowlist / admins | `$BUHTIG_GITHUB_LOGINS`, `$BUHTIG_GITHUB_ADMIN_LOGINS` | empty |
| Dev mode (any origin) | `$BUHTIG_DEV=1` | off; `bun run dev` and `demo` set it |
| Webhooks to private addresses | `$BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1` | off |
| gh mode on a non-loopback host | `$BUHTIG_UNSAFE_GH_REMOTE=1` | refused without it: gh mode is an unauthenticated proxy to your GitHub token |
| Access log | `$BUHTIG_LOG=none` silences it | one line per request |

`off`, `0`, `false` and `no` all switch a feature off. With `BUHTIG_MIRRORS=off` the `/remotes`, `/repos/:o/:r/mirror` and `/federation` routes answer 404, `buhtig mirror` refuses, the sync scheduler never starts, and a repo cannot be created as a mirror; existing mirrors are served as ordinary repos and never contact their upstream again. `BUHTIG_FEDERATION=off` hides `/.well-known/buhtig` alone, so the instance still mirrors from others but publishes nothing about itself. Neither switch touches hosting, git, the API or the UI.

If the port comes from the default and is busy, buhtig tries the next ports and logs the real URL. An explicit port (`--port` or `$PORT`) that is busy is an error.

Data dir layout:

```
buhtig-data/
  buhtig.db                       SQLite (WAL)
  repos/.by-id/<repo id>.git      bare repos, keyed by immutable database ID
  actions-blobs/<repo id>/        Actions artifacts and caches
```

Migrations are embedded in the binary and run at startup. Existing `repos/<owner>/<name>.git` directories migrate to immutable repository-ID paths when the data directory opens, including standalone mirror and search commands. Migration journals let interrupted moves resume; a process-safe lock serializes moves and publication. Ambiguous ownership, symlinks or conflicting directories stop the upgrade without overwriting files. Back up the full data directory before upgrading. Renames and transfers change metadata without moving repository storage. The binary reads nothing from the source tree, so it runs from any directory.

New repositories and forks prepare Git data in `repos/.by-id/.staging/<UUID>.git` before committing the repository row and publication journal together. Startup resumes interrupted publication. Unreferenced staging directories from interrupted preparation remain available for inspection and are never adopted automatically.

JSON requests are limited to 1 MiB of received bytes, independently of Content-Length. Git packs retain their separate 4 GiB request limit. Release assets stream with a 64 MiB limit; Actions uploads have their own bounded streaming protocol. See [storage and identity](docs/security-storage-auth.md), [Actions limits](docs/security-actions-hardening.md), [workflow metadata](docs/security-reusable-workflows.md), [network boundaries](docs/security-network-hardening.md), and [search and release access](docs/security-search-releases.md).

## API

JSON under `/api/v1`. Authenticate with `Authorization: Bearer <token>` or, from a browser, the `buhtig.session_token` cookie (see Accounts, sessions and CSRF). Ids of users, orgs and teams are opaque strings (Better Auth's). Lists take `?page` and `?per_page` and return a `Link` header. Errors look like `{"error":{"code":"not_found","message":"..."}}`. "Read", "write" and "admin" below mean the caller's permission on the repo; an unreadable repo is a 404. Every route goes through one pure permission function (`src/perm.ts`).

Sign-in, sign-out, the current session, password changes and session revocation are Better Auth's, under `/api/auth` (see Accounts, sessions and CSRF).

### Users and tokens

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/user` | The signed-in user |
| GET | `/users/:name` | Public profile (id, username, created_at) |
| GET, POST | `/admin/users` | Admin only: list / create users (buhtig's name rules apply) |
| PATCH | `/admin/users/:name` | Admin only: `{is_admin?, banned?, ban_reason?}`. You cannot demote or ban yourself |
| POST | `/admin/users/:name/password` | Admin only: set a password and sign that user out everywhere |
| DELETE | `/admin/users/:name` | Admin only: delete the user and the repos they own |
| GET | `/user/tokens` | List your tokens |
| POST | `/user/tokens` | Create a token (shown once) |
| DELETE | `/user/tokens/:id` | Revoke |
| GET | `/users/:name/repos` | Repos of a user that the caller can read |
| GET | `/healthz` | `{status, version}`; also served at `/healthz` without the prefix |

### Orgs and teams

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/orgs` | List yours / create |
| GET, PATCH, DELETE | `/orgs/:org` | |
| GET | `/orgs/:org/members` | |
| PUT, DELETE | `/orgs/:org/members/:username` | Role `owner` or `member` |
| GET, POST | `/orgs/:org/invitations` | Owners: list / invite an existing user by username |
| DELETE | `/orgs/:org/invitations/:id` | Owners: withdraw an invitation |
| GET | `/user/invitations` | Invitations waiting for you |
| POST | `/user/invitations/:id/accept` | Join the org with the invited role |
| POST | `/user/invitations/:id/reject` | Decline |
| GET, POST | `/orgs/:org/repos` | List / create a repo in the org |
| GET, POST | `/orgs/:org/teams` | |
| GET, PATCH, DELETE | `/teams/:id` | |
| GET | `/teams/:id/members` | |
| PUT, DELETE | `/teams/:id/members/:username` | |
| GET | `/teams/:id/repos` | |
| PUT, DELETE | `/teams/:id/repos/:owner/:repo` | Grant `read`, `write` or `admin` |

### Repos

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/user/repos` | List yours / create (visibility `private`, `internal` or `public`) |
| GET, PATCH, DELETE | `/repos/:owner/:repo` | `PATCH` takes `name` (storage keeps its immutable ID), `description`, `visibility`, `default_branch` |
| POST | `/repos/:owner/:repo/transfer` | `{owner}`: hand the repo to yourself or an org you own. Team grants from the old org are dropped; collaborators stay |
| GET | `/repos/:owner/:repo/collaborators` | |
| PUT, DELETE | `/repos/:owner/:repo/collaborators/:username` | |

### Browse

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/repos/:owner/:repo/branches` | |
| GET | `/repos/:owner/:repo/tags` | |
| GET | `/repos/:owner/:repo/commits` | `?sha=<branch or sha>` |
| GET | `/repos/:owner/:repo/commits/:sha` | With per-file patches |
| GET | `/repos/:owner/:repo/tree/:ref/*path` | Directory listing |
| GET | `/repos/:owner/:repo/raw/:ref/*path` | Raw file bytes |
| GET | `/repos/:owner/:repo/compare/:base...:head` | |

### Issues, labels and comments

Issues and pull requests share one number sequence per repo.

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/repos/:owner/:repo/labels` | |
| GET, PATCH, DELETE | `/repos/:owner/:repo/labels/:name` | |
| GET, POST | `/repos/:owner/:repo/issues` | |
| GET, PATCH | `/repos/:owner/:repo/issues/:n` | |
| POST | `/repos/:owner/:repo/issues/:n/close` | |
| POST | `/repos/:owner/:repo/issues/:n/reopen` | |
| GET, POST, PUT | `/repos/:owner/:repo/issues/:n/labels` | PUT replaces |
| DELETE | `/repos/:owner/:repo/issues/:n/labels/:name` | |
| POST, DELETE | `/repos/:owner/:repo/issues/:n/assignees` | |
| GET, POST | `/repos/:owner/:repo/issues/:n/comments` | |
| GET, PATCH, DELETE | `/repos/:owner/:repo/issues/:n/comments/:id` | |
| GET, POST | `/repos/:owner/:repo/milestones` | GitHub parity; `state` query filters |
| GET, PATCH, DELETE | `/repos/:owner/:repo/milestones/:number` | PATCH takes `state`; DELETE drops it and frees its issues |
| PATCH | `/repos/:owner/:repo/issues/:n` with `milestone` | `milestone`: number or `null` to clear; emits `milestoned` / `demilestoned` |
| GET | `/repos/:owner/:repo/issues?milestone=` | A milestone number, `none` or `*` |

### Projects

Projects v2 the GitHub way: custom fields (status, text, number, date, single select, iteration), items that are drafts or any issue you can read, and board (kanban) and table views. A new project gets a `Status` field with `Todo / In Progress / Done` and one view of each layout — GitHub's defaults. GitHub exposes this only through GraphQL; buhtig ports the domain model to REST (the design is `docs/projects-spec.md`).

Permissions: a user project is its owner's; an org project is writable by members (admin for owners); a repo project follows the repo's permission. Anything you can't read is a 404. Adding an issue needs read on its repo. Project reads and mutation responses omit linked issues the viewer cannot currently read, including after repository access is removed. Field options must belong to the project in the URL. Closed projects remain editable; repeated closes preserve their original close time, and reopening clears it.

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/user/projects` | Your own |
| GET, POST | `/orgs/:org/projects` | Members |
| GET, POST | `/repos/:owner/:repo/projects` | POST needs write |
| GET, PATCH, DELETE | `/projects/:id` | PATCH takes `title`, `short_description`, `readme`, `state` |
| POST | `/projects/:id/close`, `/reopen` | |
| GET, POST | `/projects/:id/fields` | `{name, type}`; `type` in `status, text, number, date, single_select, iteration` |
| PATCH, DELETE | `/projects/:id/fields/:fid` | |
| POST, PATCH, DELETE | `/projects/:id/fields/:fid/options[/:oid]` | Select-like fields only; iterations also take `start_date`, `duration_days` |
| GET, POST | `/projects/:id/views` | `{name, layout: board\|table, group_by, visible_fields}` |
| PATCH, DELETE | `/projects/:id/views/:vid` | |
| GET, POST | `/projects/:id/items` | `{type: "draft", title, body}` or `{type: "issue", owner, repo, number}` |
| PATCH, DELETE | `/projects/:id/items/:iid` | PATCH takes `title`, `body`, `archived` |
| PUT | `/projects/:id/items/:iid/fields/:fid` | `{option_id}` / `{text}` / `{number}` / `{date}` / `null` to clear — the kanban move |

### Pull requests

Head and base are branches of the same repo (no forks yet). Mergeability comes from `git merge-tree --write-tree`. Merges are written with `commit-tree` and `update-ref`, with no working tree.

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/repos/:owner/:repo/pulls` | |
| GET, PATCH | `/repos/:owner/:repo/pulls/:n` | |
| POST | `/repos/:owner/:repo/pulls/:n/close` | |
| POST | `/repos/:owner/:repo/pulls/:n/reopen` | |
| GET | `/repos/:owner/:repo/pulls/:n/files` | |
| GET | `/repos/:owner/:repo/pulls/:n/commits` | |
| GET, POST | `/repos/:owner/:repo/pulls/:n/reviews` | `event`: `APPROVE`, `REQUEST_CHANGES`, `COMMENT` |
| GET, POST | `/repos/:owner/:repo/pulls/:n/comments` | |
| GET | `/repos/:owner/:repo/pulls/:n/merge` | Mergeability check |
| PUT, POST | `/repos/:owner/:repo/pulls/:n/merge` | `merge_method`: `merge` or `squash` |

| GET, POST | `/repos/:owner/:repo/releases` | `latest` and `tags/:tag` too; a missing tag is created at `target_commitish`. Draft metadata and assets require write access |
| GET, PATCH, DELETE | `/repos/:owner/:repo/releases/:id` | PATCH publishes a draft with `{draft: false}` |
| POST | `/repos/:owner/:repo/releases/:id/assets?name=` | Raw body; GET/DELETE `/releases/assets/:id` |
| GET, PUT | `/repos/:owner/:repo/topics` | PUT `{names: [...]}` replaces; GitHub's topic rules |
| GET | `/repos/:owner/:repo/stargazers` | |
| GET, PUT, DELETE | `/user/starred/:owner/:repo` | 204 / 404 answers "have I starred it" |
| GET | `/user/starred` | Your stars |
| GET | `/search/repositories`, `/search/issues`, `/search/code`, `/search/users` | `?q=` with GitHub's qualifiers: `repo: type: state: is: label: author: assignee: milestone: path: language: number:` |
| GET | `/search?q=` | Local groups (`repositories`, `code`, `issues`, `users`) always check current permissions, including `repo:` qualifiers. Administrators also receive GitHub.com results when a token-bearing remote exists |
| GET | `/search/remote?q=` | Administrator-only GitHub.com search using instance credentials |
| GET | `/admin/search/stats` | Admin: index row counts, code queue, remote rate status |

Search is SQLite FTS5 inside the same database (`docs/search-spec.md`): a trigram index over default-branch code (indexed on push, delta) and a stemmed index over issues, PRs, comments, repos, users, orgs, projects, milestones and labels (indexed in the same transaction as each write). Code search needs 3+ characters and matches identifier substrings; prose matches are prefix matches (`nin` finds `nina`). Results are filtered to the repos the caller can read. When the instance has a GitHub remote, search also queries GitHub itself with that token — results are grouped, never blended, cached 60 s, and skipped when the rate limit is low. `buhtig search reindex [--data dir]` rebuilds both indexes; a schema bump rebuilds automatically on start.

Code indexing checks tree modes, paths and blob sizes before reading file content. Each repository pass reads at most 20,000 eligible regular blobs and 32 MiB in total; a blob is at most 512 KiB. Binary files count toward the read budget even when rejected. Files beyond these limits are omitted from code search. Contents are processed one file at a time, and overlapping passes for a repository are serialized.

`PATCH /repos/:owner/:repo` also takes `archived` (read-only for everyone; PATCH and DELETE still work for admins) and `topics`. Pull requests take `draft` on create and update (`ready_for_review` / `converted_to_draft` events); a draft cannot merge.

| GET, POST | `/repos/:owner/:repo/forks` | Anyone who can read forks; `POST` into your namespace (or `{organization}`); a bare clone with `forked_from_id` |
| GET, POST, DELETE | `/repos/:owner/:repo/pulls/:n/requested_reviewers` | `{reviewers: [names]}`; a submitted review clears the reviewer's request |
| GET, POST | `/repos/:owner/:repo/statuses/:sha` | `POST`: `{state: error\|failure\|pending\|success, context?, description?, target_url?}` (write) |
| GET | `/repos/:owner/:repo/commits/:sha/status(es)` | `status` is the combined worst of the latest per context |
| GET | `/repos/:owner/:repo/codeowners?ref=` | The parsed rules: `{file, rules: [{pattern, owners}]}` |

Pull requests accept `head: "owner:branch"` — a fork's branch (GitHub's cross-repo format); the fork's objects are fetched into the base repo and re-synced when the fork moves. Branch protection takes `require_codeowners`: changed files then need an approving review from one of their CODEOWNERS owners (`.github/CODEOWNERS`, last match wins, `@user` and `@org/team` owners). Merge checks read CODEOWNERS from the PR's base commit, including when its base is not the default branch.

A fork cannot become more public than any of its sources. Reading a fork also
requires access to every source in its ancestry, so revoking source access or
making a source private takes effect on existing forks immediately. Deleting a
source through the repository service preserves its audience restriction for
surviving forks. A direct owner/organization database cascade without that
snapshot denies access to the surviving forks. Migration 19 records fork
provenance independently of the displayed parent relation.

### Branch protection

Admin on the repo. `pattern` is a branch name or glob. Flags: `block_force_push`, `block_deletion`, `require_pr`, `required_approvals`. Enforced on push by the `pre-receive` hook and on merge.

`*` and `?` stay within a branch path segment; `**` can cross `/`. Patterns
are matched iteratively without regular-expression backtracking.

An approval counts only for the current PR head commit and while its reviewer is unbanned and still has write access. New head commits require fresh approval; removing a reviewer's access removes their approval from the count. This applies to the displayed count, required approvals and code-owner approval.

Renaming a file requires code-owner approval for both its original path and its
destination. If those paths have different owner groups, each group must approve.
This also applies when renaming the CODEOWNERS file itself.

| Method | Path |
| --- | --- |
| GET, POST | `/repos/:owner/:repo/branch-protections` |
| GET, PATCH, DELETE | `/repos/:owner/:repo/branch-protections/:id` |

### Webhooks

Admin on the repo. Events: `push`, `issues`, `issue_comment`, `pull_request`, `pull_request_review`. A hook URL is resolved and checked before it is saved and again before every delivery: loopback, private, link-local (including `169.254.169.254`), CGNAT and unique-local targets are refused. `BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1` allows them, which is what a homelab wants. Each delivery is a JSON body with headers `X-Buhtig-Event`, `X-Buhtig-Delivery` and `X-Buhtig-Signature-256: sha256=<hmac>` (HMAC-SHA256 of the raw body with the hook's secret). Failed deliveries are retried with backoff and every attempt is logged. Secrets are never returned by the API (only `has_secret`). Retries are in-memory timers: a restart marks pending deliveries `failed`, and you can redeliver them.

| Method | Path |
| --- | --- |
| GET, POST | `/repos/:owner/:repo/hooks` |
| GET, PATCH, DELETE | `/repos/:owner/:repo/hooks/:id` |
| GET | `/repos/:owner/:repo/hooks/:id/deliveries` |
| GET | `/repos/:owner/:repo/hooks/:id/deliveries/:delivery` |
| POST | `/repos/:owner/:repo/hooks/:id/deliveries/:delivery/redeliver` |

### Actions

Reading a run needs read on the repo, re-running or cancelling needs write, and secrets, variables and runners need admin. A job's log is `text/plain`; `?format=json&after=<seq>` returns only the lines after that sequence number, which is how the UI follows a running job. Secrets are write-only: the API returns names and timestamps, never values.

| Method | Path |
| --- | --- |
| GET | `/repos/:owner/:repo/actions/workflows` |
| GET | `/repos/:owner/:repo/actions/runs` (`?workflow=`, `?branch=`, `?event=`, `?status=`) |
| GET, DELETE | `/repos/:owner/:repo/actions/runs/:id` |
| GET | `/repos/:owner/:repo/actions/runs/:id/jobs` |
| POST | `/repos/:owner/:repo/actions/runs/:id/rerun`, `/cancel` |
| POST | `/repos/:owner/:repo/actions/workflows/:workflow/dispatches` (`{ref, inputs}`) |
| GET | `/repos/:owner/:repo/actions/jobs/:id`, `/logs` |
| GET, DELETE | `/repos/:owner/:repo/actions/artifacts/:id` (`/zip` downloads it) |
| GET, DELETE | `/repos/:owner/:repo/actions/caches`, `/caches/:id` |
| GET, PUT, DELETE | `/repos/:owner/:repo/actions/secrets[/:name]`, `/actions/variables[/:name]` |
| GET, PUT, DELETE | `/orgs/:org/actions/secrets[/:name]`, `/orgs/:org/actions/variables[/:name]` |
| GET, DELETE | `/repos/:owner/:repo/actions/runners[/:id]` |
| POST | `/repos/:owner/:repo/actions/runners/registration-token` |

Runners speak their own routes, authenticated by a runner or job token rather than a user credential: `POST /api/v1/runners/register`, `/runners/jobs/acquire` (a 25 s long poll), `/runners/jobs/:id/{lease,logs,steps,complete}`, plus the artifact and cache protocols under `/api/v1/actions-results` and `/api/v1/actions-cache`.

### Git smart HTTP

Not under `/api/v1`. HTTP basic auth (username + token). Protocol v2 is passed through via `Git-Protocol`. The dumb protocol is not supported.

| Method | Path | Needs |
| --- | --- | --- |
| GET | `/:owner/:repo.git/info/refs?service=git-upload-pack` | read (anonymous on public repos) |
| POST | `/:owner/:repo.git/git-upload-pack` | read |
| GET | `/:owner/:repo.git/info/refs?service=git-receive-pack` | write |
| POST | `/:owner/:repo.git/git-receive-pack` | write |

### Mirrors and federation

| Method | Path | Needs |
| --- | --- | --- |
| GET, POST | `/remotes` | admin: named upstreams; the token is write-only (`has_token`) |
| PATCH, DELETE | `/remotes/:name` | admin: rotate the token / remove |
| GET | `/repos/:o/:r/mirror` | read: mode, url, `last_sync_at`, `last_error` |
| PUT, DELETE | `/repos/:o/:r/mirror` | admin: attach or reconfigure / unlink |
| POST | `/repos/:o/:r/mirror/sync` | write: sync now (502 with the git error when the upstream fails) |
| GET | `/user/mirrors` | the caller's mirrors |
| GET | `/federation/repos` | anonymous: this instance's public repos with clone URLs |
| GET | `/.well-known/buhtig` | anonymous, outside `/api/v1`: node id, name, version, API and git URLs |

`POST /api/v1/user/repos` and `POST /api/v1/orgs/:org/repos` take an extra `mirror` object, which creates the repo as a replica.

`POST /internal/pre-receive` is used by the hook and is guarded by a per-process secret; it is not part of the public API.

## Mirrors and federation

Any repo can be a replica of an upstream anywhere — GitHub, another buhtig, any git HTTP host — and everything else (browse, issues, PRs, permissions, webhooks, the UI) works on it as usual. `docs/federation-spec.md` has the design.

```sh
# a full replica of a public GitHub repo
$ buhtig mirror add ada/kernel --from https://github.com/torvalds/linux.git --mode full

# metadata only: commits and trees, blobs fetched lazily — seconds instead of minutes
$ buhtig mirror add ada/kernel --from https://github.com/torvalds/linux.git --mode minimal

# a fast cache in front of GitHub: refreshed on clone, at most once every 60s
$ buhtig mirror add ada/kernel --from https://github.com/torvalds/linux.git --mode proxy --ttl 60

# a private upstream: the token is kept on a remote, never in git config or a URL on disk
$ buhtig mirror add ada/kernel --from https://github.com/acme/private.git --token ghp_xxx
```

| Mode | Fetches | For |
| --- | --- | --- |
| `full` | everything | a replica you could serve if the upstream vanished |
| `minimal` | `--filter=blob:none`, optionally one branch | cheap replication; blobs are backfilled on the first clone |
| `proxy` | `minimal` plus pull-through on read | a cache in front of GitHub |

**Proxy.** A `proxy` mirror syncs on the first request of a clone or fetch when it is older than `ttl_s` (default 60s), then serves from local disk. So a cold clone costs one upstream fetch and every clone inside the window costs none; concurrent clones share one in-flight sync. If the upstream is down and the mirror already has refs, buhtig logs it and serves what it has.

**Hydration.** A blobless mirror cannot serve a clone — git's `upload-pack` will not lazily fetch from a promisor remote while serving, and the client sees `fatal: early EOF`. So the first clone of a `minimal` or `proxy` mirror backfills the blobs first, once; after that the repo is complete and every sync is unfiltered. Replicating a thousand repos stays cheap, and only the ones people clone cost full size.

**Read-only.** A mirrored repo rejects pushes — and pull request merges — with 403 — its refs belong to the upstream. `DELETE /repos/:o/:r/mirror` (or `buhtig mirror remove`) unlinks it and the repo becomes an ordinary writable repo holding everything replicated, which is also how you adopt a GitHub repo.

**Federation.** An instance publishes `/.well-known/buhtig` and `GET /api/v1/federation/repos` (public repos with clone URLs). Another instance mirrors from those URLs with the commands above; nothing on the first instance has to know the second exists. Private repos federate the same way with a token on a remote.

Upstream URLs go through the same SSRF guard as webhooks on every sync, not only when the mirror is created: loopback and private addresses are refused unless `BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1`. One fetch runs per repo at a time, and a fetch is killed after 120s. A remote's token is sealed at rest like an Actions secret (same `BUHTIG_SECRET_KEY`); the API only ever reports `has_token`. Mirroring replicates git data only — issues and pull requests are not copied — and pushing back to an upstream is not supported.

## Actions

buhtig runs GitHub Actions workflows. Parsing, validation and `${{ }}` use
GitHub's `@actions/workflow-parser` and `@actions/expressions`. Supported triggers
and action types are listed below; the runner's policy controls networking,
image pulls and Dockerfile builds.

A push or a pull request is matched against every workflow **at that commit**,
planned (matrix × `needs`) and written to the queue. Runners drain it: the
server holds all the state, a runner holds none, and adding capacity is running
`buhtig runner` again somewhere else. `docs/actions-spec.md` has the design and
the threat model; `docs/actions-runtime-spec.md` has the runtime.

### Locally, with no server

```sh
$ buhtig actions list
.github/workflows/ci.yml  CI
  on: push, pull_request
  job: check

$ buhtig actions validate
1 workflow(s), 0 with errors

$ buhtig actions run --event push --ref refs/heads/main --secret NPM_TOKEN=...
=== CI / build (20)
hello from node 20
  success  Run echo "artifact=app.tar" >> "$GITHUB_OUTPUT"
=== build (20): success
```

### With the server: a queue and runners

```sh
# on the server: a one-shot registration token (repo admin)
$ curl -X POST -H "authorization: Bearer $TOKEN" \
    https://buhtig.example/api/v1/repos/acme/widgets/actions/runners/registration-token
{"token":"bhrt_…","expires_at":"…"}

# on the runner box: exchange it for this runner's own token
$ buhtig runner --url https://buhtig.example --registration-token bhrt_… \
    --name ci-1 --labels linux,ubuntu-latest
registered runner #1 "ci-1" with labels self-hosted, linux, ubuntu-latest

# then run it
$ docker pull catthehacker/ubuntu:act-22.04
$ buhtig runner --url https://buhtig.example --token bhr_… \
    --image ubuntu-latest=catthehacker/ubuntu:act-22.04
buhtig runner "ci-1" on https://buhtig.example (backend: docker, 1 job(s) at a time)
→ acme/widgets #7 build (20)
```

Runs, jobs and streaming logs are on the repo's **Actions** tab, and under
`/api/v1/repos/:owner/:repo/actions/…` in GitHub's shapes.

A job carries a token scoped to its own run. It is the `GITHUB_TOKEN` the steps
see, a read-only git credential for that one repo (so `actions/checkout` works),
and the credential for the artifact and cache services. Reads and writes require
an active job and an unexpired lease. Credentials expire six hours after the
attempt starts; heartbeats cannot extend that limit or revive an expired lease.
Completion revokes the token. Signed upload and download URLs are bound to that
attempt and stop working when its credential is revoked or expires. Users can
still download completed artifacts through the repository API with their own
credentials.

Runner job requests also send `X-Buhtig-Job-Token` alongside the runner's bearer
credential. Reports from an earlier attempt cannot change a retry, even on the
same runner. Upgrade the runner and server together. The runner flushes logs
before reporting completion.

Set `BUHTIG_PUBLIC_URL=https://git.example.com` on the server when runners connect
from another machine or through a TLS proxy. Clone, API, artifact and cache URLs
use that origin. The value cannot contain credentials, a path prefix, a query or
a fragment. Local hook callbacks keep their internal HTTP address.

Runners filter repository/org scope and labels before traversing the queue in
pages. Jobs blocked on dependencies or concurrency cannot hide eligible work
behind a fixed prefix of unrelated jobs. Jobs that can be skipped through their
condition or dependencies are still resolved without requiring a matching image.

### The boundary

**The host backend has no boundary.** Steps run as processes on the runner's
machine, which is correct for a single-tenant box and wrong for anything where
someone who can push a branch is not someone you would give a shell to. The
default backend is `docker` — one container per job, no docker socket mounted,
`--cap-drop ALL --cap-add DAC_OVERRIDE` (without that one capability a container
root cannot read the step script on a mount it does not own),
`--security-opt no-new-privileges`, a read-only root with tmpfs for `/tmp` and
`/home`, and bind mounts for the workspace, the job temp directory and the
actions cache. `--backend host` refuses to start without
`--unsafe-host`.

Docker jobs and sibling actions default to `--network none`. Services require
`BUHTIG_RUNNER_UNSAFE_NETWORK=1` on the runner. That switch restores bridge
networking and gives workflow code access to the runner's network, including
host and private-network services. Use it only on a dedicated runner whose
workflows you trust. Network-dependent steps, including artifact/cache clients,
need that opt-in; the runner itself still checks out the repository before
starting the container.

Pre-pull the images the runner may use. Automatic image pulls require
`BUHTIG_RUNNER_ALLOW_PULLS=1`; custom registries also require the unsafe-network
switch. Dockerfile actions require `BUHTIG_RUNNER_ALLOW_BUILDS=1` because their
build executes in the Docker daemon outside the job container's resource
ceilings. Use prebuilt images for untrusted workflows. An enabled build has no
network unless the unsafe-network switch is also set.

The job timeout covers preparation, action resolution, execution and post steps.
Output is bounded before log masking and transport: at most 8 KiB per line,
4 MiB of raw output, 10,000 lines and 4,096 workflow commands per job. Exceeding
a bound fails the job. The runner bounds its upload queue and serializes log
requests; network errors, HTTP 429 and server errors get up to three attempts
with a ten-second timeout per attempt. Other HTTP errors fail immediately.
Upload batches stay below 512 KiB; queued and in-flight JSON stay below 4 MiB
and 4,000 lines. An exhausted queue or upload failure aborts the job.

The `set-env` and `add-path` stdout commands fail the job before changing its
environment. Write to `$GITHUB_ENV` or `$GITHUB_PATH` instead. Other supported
workflow commands, including masks and outputs, remain available.

Runtime step conditions evaluate `hashFiles()` asynchronously within the
workspace. Hashing never follows symlink directories and rejects matched
symlinks, special files, absolute paths and parent traversal. Each condition
is limited to 8 MiB per file, 32 MiB of input, 10,000 directory entries and file
reads, depth 64, 64 hash calls and five seconds. Exceeding a limit fails the job;
job cancellation also interrupts hashing.
The entry and depth limits include unmatched paths. Each hash call accepts at
most 255 patterns, 4,096 characters per pattern and 16 KiB of pattern text.

`runs-on: ubuntu-latest` means whatever the operator's `--image` map says it
means; there is no pool to rent.

### Reusable workflows

A job may be a call rather than steps — `uses: ./.github/workflows/build.yml`, or
`owner/repo/.github/workflows/build.yml@ref` — with `with:`, `secrets:` and
`needs:` as on GitHub, nested up to four levels.

```yaml
jobs:
  build:
    needs: [lint]
    uses: ./.github/workflows/build.yml
    with: { version: "1.4.0" }
    secrets:
      TOKEN: ${{ secrets.NPM_TOKEN }}
  announce:
    needs: [build]
    runs-on: ubuntu-latest
    steps:
      - run: echo "built ${{ needs.build.outputs.artifact }}"
```

The call is expanded **once, when the run is recorded**: the called workflow is
read at that commit, planned, and its jobs become rows of the calling run named
`build / compile`. A runner therefore never resolves a call — it is handed a
leaf workflow and the leg to run. `needs: [build]` waits for the whole group,
and reads the outputs `on.workflow_call.outputs` declares, not a merge of the
called workflow's internals.

A called workflow sees only what it was passed: the `inputs` (checked against
what it declares, with defaults filled and types coerced) and the secrets named
in `secrets:` — or the caller's own set with `secrets: inherit`, which composes
down a chain rather than widening at each step. A secret is passed by name
(`${{ secrets.NPM_TOKEN }}`), so no secret value is ever written to the queue.

Re-running a workflow copies its recorded execution snapshot into a new attempt.
Dispatch inputs, reusable workflow source, matrix legs, secret-name mappings and
declared call outputs are preserved even if the branch has changed. Jobs start
with fresh execution state and credentials. Workflow and job concurrency groups
apply to reruns too.
If the recorded workflow failed planning, its rerun records the same failure
without cancelling or blocking other runs in the concurrency group.

### Concurrency

`concurrency:` is honoured at workflow and job level, with `cancel-in-progress`. Groups are scoped to the repository; equal group names in different repositories neither block nor cancel each other:

```yaml
concurrency:
  group: deploy-${{ github.ref }}
  cancel-in-progress: true
```

One run of a group runs, one waits, and a third replaces the one that was
waiting — the superseded run is cancelled with a reason that says so. Without
`cancel-in-progress` the new run simply stays queued until the older one
finishes: no job of it is handed out in the meantime. Cancelling a job that is
already running is a message rather than a state change — the runner holding it
is told to stop at its next heartbeat and reports back `cancelled`.

### Run workflow

`on: workflow_dispatch` puts a **Run workflow** button on the repo's Actions
tab, built from the inputs the workflow declares (`choice` becomes a select,
`boolean` a checkbox, with the declared defaults). The same thing over the API:

```sh
curl -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"ref":"main","inputs":{"target":"production","version":"1.4.0"}}' \
  https://buhtig.example/api/v1/repos/acme/widgets/actions/workflows/release.yml/dispatches
```

The ref is resolved to the commit it points at and the workflow is read from
*that* commit, so a dispatch records what will actually happen. Inputs are
validated server-side whatever sent them.

### Secrets and variables

Repo and org scoped, a repo secret shadowing the org's. Secrets are sealed with
XChaCha20-Poly1305 under a key derived from `$BUHTIG_SECRET_KEY`, decrypted only
to hand to a job the server scheduled, and registered with the log masker before
the job's first step — a secret echoed by a step is `***` in storage, not just
in the UI. A fork pull request gets no repository or organization secrets and a
read-only git token. Every PR writes caches under `refs/pull/<number>/head`,
separate from branch caches and other PRs; it can restore its own cache and the
default branch's cache. Pushes keep their branch scope. Stored PR identity also
controls queued legacy runs and reruns: an unknown identity gets no secrets and
a run-specific pull ref. Existing branch cache entries are not deleted.

```sh
curl -X PUT -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"value":"s3cret"}' \
  https://buhtig.example/api/v1/repos/acme/widgets/actions/secrets/NPM_TOKEN
```

### What works

`push` / `pull_request` / `schedule` / `workflow_dispatch` filters (branches,
tags, paths, types, with GitHub's `*`/`**`/`!` dialect), `strategy.matrix` with
`include` and `exclude`, `needs` with job `outputs`, `if:` with the status
functions, `continue-on-error`, `timeout-minutes`, `defaults.run`, every shell,
the runtime files (`$GITHUB_OUTPUT`, `$GITHUB_ENV`, `$GITHUB_PATH`,
`$GITHUB_STEP_SUMMARY`), the `::workflow command::` protocol, secret masking,
`uses:` for JavaScript, composite and docker actions (local or fetched from
github.com), `container:` and `services:`, `actions/upload-artifact` and
`download-artifact` (v4), `actions/cache` (v3 and v4), reusable workflows
(`jobs.<id>.uses`), `concurrency:` groups at workflow and job level, and
`workflow_dispatch` with its inputs.

Matrix expansion is limited to 256 combinations per job, including intermediate
products before `exclude` and combinations appended by `include`. A workflow
can expand to at most 1,024 jobs, including reusable workflows. Exceeding a
planning limit records a failed run. Reusable expansion has separate 8 MiB
budgets for resolved/parsing source and stored job workflow content. Each counts
the root once; repeated calls and called source repeated across matrix legs
count toward their respective budget. Commit workflow discovery accepts at most
128 workflow files and 8 MiB of metadata per commit, with a 1 MiB limit per
regular file; symlinks and oversized files produce workflow diagnostics.

Not yet: the `workflow_run` and `repository_dispatch` triggers, and deployment
environments with their approvals. `pull_request_target` is not missing but
refused — see below.

| Setting | Meaning |
| --- | --- |
| `$BUHTIG_SECRET_KEY` | key Actions secrets are sealed with (hex, base64 or a passphrase); required with `NODE_ENV=production` when Actions or mirrors are enabled; development can keep a generated key in the database |
| `$BUHTIG_PUBLIC_URL` | public HTTP or HTTPS origin advertised to remote runners; local hook callbacks remain internal |
| `$BUHTIG_ACTIONS=off` | turn the whole feature off: no runs are recorded and the `/actions`, `/runners` and results routes 404 |
| `$BUHTIG_ACTIONS_REGISTRY` | where `owner/repo@ref` actions are fetched from (default `https://github.com`) |
| `$BUHTIG_ACTIONS_ALLOW` | comma-separated `owner/repo` globs an action must match to be fetched; unset allows everything |

Actions artifacts and caches share a 1 GiB repository quota and a 5 GiB instance
quota by default. `BUHTIG_ACTIONS_REPO_QUOTA_BYTES` and
`BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES` set positive integer byte limits. Staged
blocks, unfinished uploads and temporary copies count toward these budgets;
atomic replacement can need room for both copies. Uploads return HTTP 413
before writing beyond the remaining budget. `BUHTIG_MAX_BLOB_BYTES` can lower
the separate 10 GiB per-blob ceiling.

Artifact deletion removes the stored bytes under the upload lock. The storage
sweeper also removes recognized orphan files older than 24 hours, including
files left by deleted repositories or users. It skips active uploads, follows
no symlinks and advances through 10,000-file batches; manual sweeps finish the
traversal. Back up the complete
data directory before upgrading an existing installation.

## Operating

```sh
docker build -t buhtig .
# Load BUHTIG_SECRET_KEY from your secret manager before starting the container.
docker run -p 7070:7070 -v buhtig-data:/data -e BUHTIG_SECRET_KEY \
  -e BUHTIG_PUBLIC_URL=https://git.example.com buhtig
```

The image is the binary plus git; the data dir is a volume at `/data`. Generate a
32-byte key once with `openssl rand -hex 32`, store it in your secret manager,
and reuse it on every restart and restore. Production startup refuses a missing
key when Actions or mirrors are enabled. On an existing development database,
preserve the existing `settings.actions_secret_key` when moving it to external
secret storage; choosing a different key does not re-encrypt existing values.
The old key remains in an existing database until an operator removes it after
verifying the external configuration.

**Fly.io.** `fly.toml` is in the repo: one machine, one volume, `auto_stop_machines = false`.

```sh
fly apps create buhtig
fly volumes create buhtig_data --region iad --size 10
fly secrets set BUHTIG_SECRET_KEY="$BUHTIG_SECRET_KEY"
fly secrets set BUHTIG_PUBLIC_URL=https://buhtig.fly.dev
fly deploy --ha=false
fly ssh console -C "buhtig admin create-user you --email you@example.com --password '...' --admin --data /data"
```

Run **one** machine only: SQLite and the bare repos share the volume, so a second instance would corrupt both. Fly terminates TLS, hence `BUHTIG_TRUST_PROXY=1` in `fly.toml`.

buhtig needs a real filesystem, `git` on `PATH` as a subprocess, and long-lived streaming bodies, so it runs on Fly, a VPS, Railway, Render or any container host with a volume — **not** on Vercel or Cloudflare Workers.

- **Backups.** `buhtig admin backup ./buhtig-backup.db --data ./buhtig-data` copies the database consistently while the server runs, without migrating the source database or repository directories. Also back up `<data>/repos` and `<data>/actions-blobs`. Stop writes or use a coordinated volume snapshot when backing up the database and filesystem together.
- **Behind a proxy.** Set `BUHTIG_TRUST_PROXY=1` and pass `X-Forwarded-Proto` and `X-Forwarded-Host` through: rate limits then key on the real client, and the CSRF and trusted-origin checks compare against the `https://` origin the browser used rather than the plain HTTP the proxy forwards.
- **Logs.** One line per request on stdout: method, path, status, milliseconds — no query strings, headers or bodies. `BUHTIG_LOG=none` turns it off.
- **Repacking.** After a push that changed refs, buhtig runs `git gc --auto`, so repos stay packed without a cron job.
- **Mirrors.** The scheduler refetches each mirror on its `interval_s` (default 900s, at most one repo at a time). `buhtig mirror list` shows the last sync and the last error; `buhtig mirror sync` forces a pass.
- **Node name.** `BUHTIG_NODE_NAME` sets the name published at `/.well-known/buhtig`; it defaults to the host.
- **Restore.** Put the database back at `<data>/buhtig.db`, restore `<data>/repos` and `<data>/actions-blobs`, then start `buhtig serve`. Migrations run at startup. Credentialed mirrors from an older version need an administrator to reapply their configuration before instance credentials are sent again; public upstreams continue to fetch anonymously.

## Development

```sh
bunx tsc --noEmit   # typecheck (also: bun run typecheck)
bun test            # unit and integration tests
bun run build       # web/dist, then dist/buhtig with the UI embedded
bun run build:web   # web/dist only
bun run dev         # server from source + Vite
bun run demo        # the compiled binary in demo mode
bun run e2e         # end-to-end run against dist/buhtig (builds it if missing)
```

`.github/workflows/ci.yml` runs typecheck, tests, build and e2e on every push and pull request.

Tests run the real `git` CLI against an in-process server on port 0 with a fresh temp data dir, and never touch the network beyond `127.0.0.1`. `bun run e2e` starts the compiled binary on a free port, then drives it with git and fetch: admin and token, org, team, repo, push over HTTP, clone, PR, approve, merge, fetch shows `main` moved, a read-only member's push is rejected, a protected branch rejects a force push, and a local webhook receiver gets a correctly signed `push` event. It prints one line per step and exits non-zero on any failure.

Git is spawned with argument arrays and an env that ignores the host's global and system git config.

## Versions

- **v0.1** — API, git smart HTTP, orgs, teams, issues, pull requests, branch protection, webhooks.
- **v0.2** — the web UI, inside the same binary.
- **v0.3** — identity on Better Auth: password changes, password resets, session revocation, user administration (ban and delete), org invitations, repo rename and transfer, a webhook SSRF guard, rate limits, request logs, CI, a Dockerfile and backups. `docs/gaps.md` has the reasoning, `docs/auth-spec.md` the design. **There is no upgrade path from a v0.2 database.**

- **v0.4** — mirrors, pull-through proxy and federation: replicate a repo from GitHub or another buhtig (full, minimal or proxy), named remotes with write-only tokens, `/.well-known/buhtig` and `/api/v1/federation/repos`, and a `buhtig mirror` CLI. `docs/federation-spec.md` has the design.

- **v0.6** — Actions: GitHub's workflow syntax, parsed and validated with GitHub's own parser, matrix and `needs` planning, and a host-backend executor with `buhtig actions list|validate|run`. `docs/actions-spec.md` has the design.

- **v0.5** — sign in with GitHub: Better Auth's `github` provider behind a first-login policy (`off`, `invite`, `open`), a login allowlist, username derivation from the GitHub login, and link / unlink on the account page. `docs/github-oauth-spec.md` has the design.

- **v0.7** — Actions, distributed: the run queue and tables, the runner protocol and the `buhtig runner` daemon (leases, so a dead runner costs one job), secrets and variables sealed with XChaCha20-Poly1305, the container backend with `services:` and docker actions, artifacts and caches, the GitHub-shaped `/actions` API with the UI on top, and then the three that were left open — reusable workflows, `concurrency:` groups, and `workflow_dispatch` from the UI. `docs/actions-runtime-spec.md` has the design.

- **v0.8** — milestones and projects: milestones with GitHub's REST shape (per-repo numbering, due dates, open/closed counts, `milestoned`/`demilestoned` issue events) and Projects v2 ported to REST — custom fields of six types, draft and issue items, board and table views, with a kanban UI (drag-and-drop) in the web app. `docs/projects-spec.md` has the design.

- **v0.9** — parity pass: releases (with assets), stars, topics, archived repositories (read-only through API and git, by permission collapse in one place), draft pull requests, and a search API (`/search/repositories|issues|users`) with a search page in the UI. `docs/parity-pass2.md` has the audit and the design.

- **v0.10** — universal search on SQLite FTS5 (`docs/search-spec.md`): trigram code search over default branches (delta-indexed on push), stemmed prose search over everything else (indexed transactionally on every write), GitHub's qualifier syntax, permission filtering, and a GitHub.com pass-through when a mirror remote exists — buhtig as a GitHub client. `/search` page shows local and GitHub results side by side; `buhtig search reindex` rebuilds.

- **v0.11** — the rest of `docs/parity-pass3.md`: forks (with cross-repo pull requests `owner:branch` into the base repo), review requests (cleared by a submitted review), commit statuses (combined per context), and CODEOWNERS (parsed rules, `require_codeowners` protection, merge gate per owner group). Fork button, requested-reviewers sidebar and the code-owners checkbox in the UI.

## Still missing

- Notifications and email
- SSH transport
- LFS
- SSO beyond GitHub (GitLab, Google, OIDC — the same wiring with another provider id)
- An audit log
- Push mirroring (buhtig to an upstream) and replication of issues and PRs
- A UI for mirrors (the API and CLI are the surface)
- Forks of forks' compare-page head selector (cross-repo PRs open fine through the API), reactions, discussions, wikis, deploy keys
