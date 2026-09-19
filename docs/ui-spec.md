# buhtig — web UI spec (v0.2)

A web UI for buhtig, shipped inside the same binary. `dist/buhtig serve`
serves the API, git smart HTTP and the UI from one port; nothing sits beside
the binary but git. Everything in `docs/spec.md` still holds; this adds to it.

## Stack

- **UI:** Vite + React 19 + TypeScript (strict) in `web/`, built to
  `web/dist/` (gitignored). One `package.json` and one `bun.lock` at the root.
- **Components:** shadcn/ui (Tailwind CSS v4 via `@tailwindcss/vite`,
  lucide-react icons). Light and dark mode: system default plus a toggle.
- **Routing and data:** TanStack Router (typed routes) and TanStack Query.
  One typed API client, `web/src/lib/api.ts`; every screen goes through it.
- **Server:** the existing Hono app. It serves the built UI; the UI uses only
  `/api/v1`.

## Serving

- `GET /assets/*`: hashed Vite output, `Cache-Control: public,
  max-age=31536000, immutable`.
- Any other `GET`/`HEAD` that is not `/api/*`, `/internal/*`, `/healthz` or
  a git smart-HTTP path (`/:owner/:repo.git/...`) returns `index.html`
  (`Cache-Control: no-cache`), so deep links work. Unknown `/api/*` paths
  stay JSON 404s.
- **Embedding.** `bun run build` runs `vite build`, then embeds every file in
  `web/dist` into the compiled binary (Bun `with { type: "file" }` imports or
  `Bun.embeddedFiles`), then `bun build --compile`. The binary serves the UI
  from any directory. From source, `serve` serves `web/dist` when it exists
  and otherwise a one-line page saying to run `bun run build:web`.
- **A fresh clone passes typecheck and `bun test` before any web build.**
  Whatever the build generates is either not imported statically or has a
  committed stub.
- **Headers on UI responses:** `Content-Security-Policy: default-src 'self';
  img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self';
  connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.

## Browser auth (server additions)

- **Sessions.** `POST /api/v1/session` `{username, password}` sets
  `buhtig_session`: 32 random bytes, stored only as a SHA-256 hash in a
  `sessions` table (migration), `HttpOnly`, `SameSite=Lax`, `Path=/`,
  `Secure` when the request came over https (or `X-Forwarded-Proto: https`),
  30-day expiry. `DELETE /api/v1/session` deletes it. `GET /api/v1/session`
  returns the user, or `200 null` when there is no valid session (never a
  401: the UI asks on every page load, and on `/login` a 401 is a browser
  console error).
- The API accepts a Bearer token **or** the session cookie. Git endpoints
  never accept the cookie.
- **CSRF.** A cookie-authenticated `POST/PUT/PATCH/DELETE` must carry an
  `Origin` equal to the request's own origin (or `Sec-Fetch-Site:
  same-origin`); otherwise `403 {"error":{"code":"csrf"}}`. Bearer requests
  are unaffected.
- **Login throttle.** In memory: 10 failures per username+IP per 15 minutes,
  then `429` with `Retry-After`. Failures don't say whether the user exists.
- **Reserved names.** Users and orgs can't be named `api`, `admin`, `login`,
  `logout`, `new`, `orgs`, `settings`, `assets`, `internal`, `healthz`,
  `explore`, `dashboard` (the UI's top-level routes).
- `GET /api/v1/admin/users` (admin only) lists users; the admin page needs it.
- Other small additive endpoints are fine when a screen needs one. Each is
  documented in the README's API table and tested.

## Untrusted content

Repo files, READMEs, issue and PR text are untrusted and render on the same
origin as a signed-in session.

- **Raw endpoint.** `/api/v1/repos/:o/:r/raw/...` never serves `text/html` or
  `image/svg+xml`: text as `text/plain; charset=utf-8`, known raster images
  (png, jpeg, gif, webp) as themselves, everything else
  `application/octet-stream`. Always with `X-Content-Type-Options: nosniff`
  and `Content-Security-Policy: sandbox`.
- **Markdown** (READMEs, issue and PR bodies, comments) through react-markdown
  + remark-gfm with raw HTML off; `javascript:`/`data:` links dropped; images
  only from the same origin.
- Files and diffs are highlighted by a lazy-loaded highlighter (per-language
  dynamic imports); highlighting never blocks first paint.

## Routes (the UI's URL scheme)

| Path | Screen |
| --- | --- |
| `/login` | Sign in. Signed-out visits to private pages land here with `?next=` |
| `/` | Signed in: your repos, your orgs, open PRs and issues in your repos. Signed out: redirect to `/login` |
| `/new` | New repo (owner: you or an org you own, visibility, description) |
| `/orgs/new` | New org |
| `/settings/tokens` | Personal access tokens: create (shown once, copy button), list, revoke |
| `/admin/users` | Admin: list and create users |
| `/:owner` | User or org page: repos. Orgs also: People, Teams tabs |
| `/orgs/:org/teams/:id` | Team: members and repo grants |
| `/orgs/:org/settings` | Org settings (owners): rename/description, members and roles, delete |
| `/:o/:r` | Code: default branch tree, README, clone URL, branch/tag switcher |
| `/:o/:r/tree/:ref/*path`, `/:o/:r/blob/:ref/*path` | Directory, file (highlighted, line numbers, raw link) |
| `/:o/:r/commits/:ref`, `/:o/:r/commit/:sha` | History; commit with per-file diffs |
| `/:o/:r/branches`, `/:o/:r/tags` | Lists (branch protection shown as a badge) |
| `/:o/:r/compare/:base...:head` | Diff between refs, with "Open pull request" |
| `/:o/:r/issues`, `/issues/new`, `/issues/:n` | List (open/closed, label filter), new, detail with comments, labels, assignees, close/reopen |
| `/:o/:r/pulls`, `/pull/:n`, `/pull/:n/commits`, `/pull/:n/files` | List; conversation with reviews, mergeability and merge (merge/squash); commits; files changed |
| `/:o/:r/labels` | Labels |
| `/:o/:r/settings` | General (description, visibility, default branch, delete), `/access` (collaborators, teams), `/branches` (protections), `/hooks` and `/hooks/:id` (deliveries, redeliver) |

- `orgs` is a reserved name, so `/orgs/...` never collides with `/:owner/:repo`.
- `/issues/:n` for a pull request number redirects to `/pull/:n`.
- **Refs with slashes** (`feature/x`) in `/tree` and `/blob` resolve by the
  longest prefix that names a branch or tag.
- Controls follow permission: write/admin actions are hidden from readers,
  and the server still decides. A 404 from the API is a 404 page, never a
  crash.

## Demo mode: `buhtig demo`

`buhtig demo [--port]` (and `bun run demo`, which runs the compiled binary)
seeds a fresh temp data dir and serves it on **127.0.0.1 only**:

- Admin `demo`, users `ana` and `ben`, org `acme` with a team.
- Public repo `acme/hello` with a real history on `main` (README.md,
  `src/` with a few TypeScript files, a nested directory), branches
  `feature/greeting` and `fix/typo`, tag `v0.1.0`, labels, issue #1 (open,
  labelled, two comments), PR #2 (`feature/greeting`, one approval, mergeable),
  PR #3 (closed), branch protection on `main`, one webhook with a delivery.
- Private repo `demo/notes`.
- Every page load without a session (except `/login`) is signed in as
  `demo` automatically. Demo mode prints its URL and says it's a demo.
- Seeding writes commits with git plumbing into the bare repos; no network.

The smoke and visual checks run against `bun run demo` on `$PORT`.

## Development

- `bun run dev`: the server from source on a free port plus Vite with a proxy
  for `/api` and git paths. Never kill a process that holds a port; pick
  another.
- `bun run typecheck` checks the server and `web/` (two tsconfigs).
- Tests (`bun test`): sessions, CSRF, throttle, reserved names, SPA fallback
  not shadowing `/api` 404s or git paths, raw-endpoint headers, the demo seed.
  In `web/`, pure helpers (ref/path resolution, diff parsing, the API
  client's error handling). No UI snapshot tests.
- `bun run e2e` also checks the compiled binary: `/` and a deep link return
  the app's HTML, an asset loads with the immutable cache header, a session
  login works, a cookie-authenticated `POST` without `Origin` is a 403.

## Not in v0.2

Search, notifications, editing files in the browser, line comments on diffs,
forks, SSH, OAuth.
