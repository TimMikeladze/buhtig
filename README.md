# bunhub

Self-hostable git hosting for teams, shipped as **one Bun binary**. It has GitHub's core: repos, orgs, teams, issues, pull requests, branch protection and webhooks. You reach it through a web UI (built into the binary), a JSON API at `/api/v1` and git smart HTTP.

All you need on the server is the `bunhub` file and `git` (2.38 or newer) on `PATH`. Git is checked at startup.

## Quick start

Build the binary (needs [Bun](https://bun.sh) 1.4+):

```sh
bun install
bun run build          # -> dist/bunhub (bun build --compile --minify)
```

Create the first admin and a token, then serve:

```sh
$ ./dist/bunhub admin create-user alice --email alice@example.com --password 'correct-horse-battery' --admin --data ./bunhub-data
created admin user alice (id 1)

$ TOKEN=$(./dist/bunhub admin create-token alice --name laptop --expires 30d --data ./bunhub-data)
created token "laptop" for alice, expires 2026-10-19T06:25:27.615Z
this is the only time the token is shown:

$ ./dist/bunhub serve --data ./bunhub-data
bunhub listening on http://127.0.0.1:7070 (data: /path/to/bunhub-data)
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

`bunhub serve` serves the UI from the same port as the API and git, so a browser at `http://127.0.0.1:7070` gets the app after `bun run build`. The UI is Vite, React 19, TanStack Router and Query, and shadcn/ui on Tailwind v4, with light and dark mode (system default plus a toggle). Its files are embedded in `dist/bunhub`; nothing sits next to the binary but `git`. Every screen talks to `/api/v1` only. The spec is `docs/ui-spec.md`.

Screens:

| Area | Paths |
| --- | --- |
| Account | `/login`, `/` (your repos, orgs, open PRs and issues), `/new`, `/orgs/new`, `/settings/tokens`, `/admin/users` |
| Users and orgs | `/:owner`, `/orgs/:org/people`, `/orgs/:org/teams`, `/orgs/:org/teams/:id`, `/orgs/:org/settings` |
| Code | `/:o/:r`, `/:o/:r/tree/:ref/*`, `/:o/:r/blob/:ref/*` (highlighted, line numbers, raw link), `/:o/:r/commits/:ref`, `/:o/:r/commit/:sha`, `/:o/:r/branches`, `/:o/:r/tags` |
| Issues | `/:o/:r/issues`, `/issues/new`, `/issues/:n`, `/:o/:r/labels` |
| Pull requests | `/:o/:r/compare/:base...:head`, `/pulls`, `/pull/:n`, `/pull/:n/commits`, `/pull/:n/files` (reviews, mergeability, merge or squash) |
| Repo settings | `/:o/:r/settings`, `/settings/access`, `/settings/branches`, `/settings/hooks`, `/settings/hooks/:id` (deliveries, redeliver) |

Controls follow permission: write and admin actions are hidden from readers, and the server still decides. A repo you cannot read is a 404 page.

### Demo mode

```sh
bun run demo           # runs ./dist/bunhub demo (builds first if dist/bunhub is missing); honours $PORT
./dist/bunhub demo --port 7070
```

```
bunhub demo on http://127.0.0.1:7070: seeded sample data in /tmp/bunhub-demo-XXXXXX, page loads are signed in as "demo".
This is a demo: the data is deleted when it stops. Ctrl-C to stop.
```

`demo` seeds a temp data dir and serves it on `127.0.0.1` only: admin `demo`, users `ana` and `ben` (all with password `demo-password`), org `acme` with a team, the public repo `acme/hello` (history on `main`, branches `feature/greeting` and `fix/typo`, tag `v0.1.0`, an issue, PRs #2 and #3, protection on `main`, a webhook with a delivery) and the private repo `demo/notes`. Page loads without a session, other than `/login`, are signed in as `demo`. The data is deleted on exit. `bun run demo` reuses an existing `dist/bunhub`, so run `bun run build` after code changes.

### Dev loop

`bun run dev` runs the server from source on a free port and Vite with a proxy for `/api` and git paths, then prints Vite's URL. Sign in with a user made by `admin create-user` against the same `--data` dir. `bun run build:web` builds `web/dist` alone. From source, `serve` serves `web/dist` when it exists and otherwise a page telling you to run it.

### Sessions and CSRF

- `POST /api/v1/session` with `{username, password}` sets `bunhub_session`: 32 random bytes, stored only as a SHA-256 hash, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` over https (or `X-Forwarded-Proto: https`), 30-day expiry. `DELETE /api/v1/session` ends it. `GET /api/v1/session` returns the user, or `200 null` when signed out (never a 401, so `/login` logs no console error).
- The API accepts a Bearer token or the session cookie. Git endpoints never take the cookie.
- CSRF: a cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` must carry an `Origin` equal to the request's own origin (or `Sec-Fetch-Site: same-origin`), else `403 {"error":{"code":"csrf",...}}`. Bearer requests are unaffected. Behind a TLS-terminating proxy, pass the public host and `X-Forwarded-Proto` through, since the origin is compared with the URL the server sees.
- Login throttle: 10 failures per username and IP in 15 minutes, then `429 {"error":{"code":"too_many_requests",...}}` with `Retry-After`. The counters are in memory. A failure never says whether the user exists.
- Reserved names: users and orgs cannot be named `api`, `admin`, `login`, `logout`, `new`, `orgs`, `settings`, `assets`, `internal`, `healthz`, `explore` or `dashboard`.

### Untrusted content

Repo files, READMEs, issues and PR text render on the session's origin. The raw endpoint (`/api/v1/repos/:o/:r/raw/...`) never serves HTML or SVG: text is `text/plain`, png/jpeg/gif/webp are themselves, everything else is `application/octet-stream`, always with `nosniff` and `Content-Security-Policy: sandbox`. Markdown has raw HTML off and drops unsafe URLs. UI responses carry a CSP (`default-src 'self'`, `frame-ancestors 'none'`), `nosniff` and `Referrer-Policy: same-origin`. Syntax highlighting loads lazily per language.

### Not in v0.2

Search, notifications, editing files in the browser, line comments on diffs, forks, SSH, OAuth.

## CLI

```
bunhub serve [--port 7070] [--host 0.0.0.0] [--data ./bunhub-data]
bunhub admin create-user <username> --email <e> --password <p> [--admin] [--data <dir>]
bunhub admin create-token <username> [--name ci] [--expires 30d] [--data <dir>]
bunhub demo [--port 7070]      (seeded sample data on 127.0.0.1, signed in as "demo")
bunhub hook pre-receive        (internal: run by git)
```

- `serve` starts the HTTP server. It stops cleanly on SIGINT/SIGTERM.
- `admin create-user` and `admin create-token` work directly on the data dir, so no server needs to be running. Passwords are hashed with argon2id.
- `--expires` takes durations like `30d`. Without it the token never expires. Tokens can be revoked with `DELETE /api/v1/user/tokens/:id`.
- `demo` seeds a temp data dir and serves it on `127.0.0.1` (see Web UI).
- `hook pre-receive` is run by git inside each repo on push. It calls back into the running server to enforce branch protection. It works from source (`bun src/cli.ts hook pre-receive`) and from the compiled binary.

## Configuration

| Setting | Source, in order | Default |
| --- | --- | --- |
| Port | `--port`, else `$PORT` | `7070` |
| Host | `--host` | `0.0.0.0` |
| Data dir | `--data`, else `$BUNHUB_DATA` | `./bunhub-data` |

If the port comes from the default and is busy, bunhub tries the next ports and logs the real URL. An explicit port (`--port` or `$PORT`) that is busy is an error.

Data dir layout:

```
bunhub-data/
  bunhub.db                       SQLite (WAL)
  repos/<owner>/<name>.git        bare repos
```

Migrations are embedded in the binary and run at startup. The binary reads nothing from the source tree, so it runs from any directory.

## API

JSON under `/api/v1`. Authenticate with `Authorization: Bearer <token>` or, from a browser, the `bunhub_session` cookie (see Sessions and CSRF). Lists take `?page` and `?per_page` and return a `Link` header. Errors look like `{"error":{"code":"not_found","message":"..."}}`. "Read", "write" and "admin" below mean the caller's permission on the repo; an unreadable repo is a 404. Every route goes through one pure permission function (`src/perm.ts`).

### Users and tokens

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/user` | The signed-in user |
| GET | `/session` | The user behind the session cookie, or `200 null` when signed out (never 401) |
| POST | `/session` | Sign in with `{username, password}`; sets the `bunhub_session` cookie. Throttled: `429` with `Retry-After` |
| DELETE | `/session` | Sign out |
| GET | `/users/:name` | Public profile (id, username, created_at) |
| GET, POST | `/admin/users` | Admin only: list / create users |
| GET | `/user/tokens` | List your tokens |
| POST | `/user/tokens` | Create a token (shown once) |
| DELETE | `/user/tokens/:id` | Revoke |
| GET | `/users/:name/repos` | Repos of a user that the caller can read |
| GET | `/healthz` | Also served at `/healthz` without the prefix |

### Orgs and teams

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/orgs` | List yours / create |
| GET, PATCH, DELETE | `/orgs/:org` | |
| GET | `/orgs/:org/members` | |
| PUT, DELETE | `/orgs/:org/members/:username` | Role `owner` or `member` |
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
| GET, PATCH, DELETE | `/repos/:owner/:repo` | |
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

### Branch protection

Admin on the repo. `pattern` is a branch name or glob. Flags: `block_force_push`, `block_deletion`, `require_pr`, `required_approvals`. Enforced on push by the `pre-receive` hook and on merge.

| Method | Path |
| --- | --- |
| GET, POST | `/repos/:owner/:repo/branch-protections` |
| GET, PATCH, DELETE | `/repos/:owner/:repo/branch-protections/:id` |

### Webhooks

Admin on the repo. Events: `push`, `issues`, `issue_comment`, `pull_request`, `pull_request_review`. Each delivery is a JSON body with headers `X-Bunhub-Event`, `X-Bunhub-Delivery` and `X-Bunhub-Signature-256: sha256=<hmac>` (HMAC-SHA256 of the raw body with the hook's secret). Failed deliveries are retried with backoff and every attempt is logged. Secrets are never returned by the API (only `has_secret`). Retries are in-memory timers: a restart marks pending deliveries `failed`, and you can redeliver them.

| Method | Path |
| --- | --- |
| GET, POST | `/repos/:owner/:repo/hooks` |
| GET, PATCH, DELETE | `/repos/:owner/:repo/hooks/:id` |
| GET | `/repos/:owner/:repo/hooks/:id/deliveries` |
| GET | `/repos/:owner/:repo/hooks/:id/deliveries/:delivery` |
| POST | `/repos/:owner/:repo/hooks/:id/deliveries/:delivery/redeliver` |

### Git smart HTTP

Not under `/api/v1`. HTTP basic auth (username + token). Protocol v2 is passed through via `Git-Protocol`. The dumb protocol is not supported.

| Method | Path | Needs |
| --- | --- | --- |
| GET | `/:owner/:repo.git/info/refs?service=git-upload-pack` | read (anonymous on public repos) |
| POST | `/:owner/:repo.git/git-upload-pack` | read |
| GET | `/:owner/:repo.git/info/refs?service=git-receive-pack` | write |
| POST | `/:owner/:repo.git/git-receive-pack` | write |

`POST /internal/pre-receive` is used by the hook and is guarded by a per-process secret; it is not part of the public API.

## Development

```sh
bunx tsc --noEmit   # typecheck (also: bun run typecheck)
bun test            # unit and integration tests
bun run build       # web/dist, then dist/bunhub with the UI embedded
bun run build:web   # web/dist only
bun run dev         # server from source + Vite
bun run demo        # the compiled binary in demo mode
bun run e2e         # end-to-end run against dist/bunhub (builds it if missing)
```

Tests run the real `git` CLI against an in-process server on port 0 with a fresh temp data dir, and never touch the network beyond `127.0.0.1`. `bun run e2e` starts the compiled binary on a free port, then drives it with git and fetch: admin and token, org, team, repo, push over HTTP, clone, PR, approve, merge, fetch shows `main` moved, a read-only member's push is rejected, a protected branch rejects a force push, and a local webhook receiver gets a correctly signed `push` event. It prints one line per step and exits non-zero on any failure.

Git is spawned with argument arrays and an env that ignores the host's global and system git config.

## Not in v0.1

(The web UI arrived in v0.2, see above.)

- SSH transport
- Forks (pull requests are within one repo)
- CI / Actions
- LFS
- Email
- OAuth / SSO
- Search
