# buhtig — auth on Better Auth (v0.3)

> v0.5 adds sign in with GitHub on top of this; see `docs/github-oauth-spec.md`.

v0.3 replaces the hand-rolled identity layer (the `users` and `sessions`
tables, argon2id hashing, the cookie code, the login throttle and
`/api/v1/session`) with [Better Auth](https://better-auth.com) 1.7, embedded in
the same binary. **No backwards compatibility:** an existing `buhtig.db` from
v0.2 is not upgraded, user ids change from integers to strings, and the old
session and admin endpoints are gone.

## Why

Password change, password reset, session revocation and user administration
were all missing and are all things an auth library already has. Keeping our
own tables meant writing them again, badly.

## Shape

- **Better Auth owns identity.** Its `user`, `session`, `account` and
  `verification` tables live in the same SQLite file, created by Better Auth's
  own migrator (`getMigrations`) at startup, before our migrations run. Our
  migrations then reference `user(id)`.
- **User, org and team ids are TEXT.** Every `user_id` / `author_id` /
  `merged_by` column is `TEXT REFERENCES user(id)`; `repos.owner_org_id` and
  `team_repos.team_id` point at Better Auth's `organization` and `team`. The
  API returns string ids.
- **Plugins:** `username` (sign in by username, which is also the repo owner
  name), `admin` (roles, list/create/ban/remove users, reset a password,
  revoke someone's sessions) and `organization` with teams enabled.
- **Password hashing** is Better Auth's scrypt. Minimum length 8.
- **Sign-up is disabled** (`disableSignUp: true`); admins create users, as before.
- **Personal access tokens stay ours.** The `tokens` table, `bh_` prefix and
  SHA-256 storage are unchanged except for the TEXT `user_id`. Git smart HTTP
  and `Authorization: Bearer` keep working exactly as documented, and no
  Better Auth session is created for them.

## Organizations

Orgs, org membership, teams and team membership are Better Auth's
`organization` plugin (teams enabled), not our tables. `orgs`, `org_members`,
`teams` and `team_members` are dropped; `organization`, `member`, `team`,
`teamMember` and `invitation` take their place. What stays ours is the part
Better Auth has no opinion about: `team_repos` (a team's permission on a repo)
and `collaborators`.

- An org's URL name is the organization's **slug**; `name` is the display name
  and defaults to the slug. Slugs share the reserved-name and owner-name rules
  with usernames, and a slug cannot collide with a username.
- Roles are `owner` and `member`, as on GitHub. An owner is admin on every
  repo the org owns.
- **Invitations are new.** `POST /api/v1/orgs/:org/invitations` (owner) invites
  an existing user by username; the invitee sees it on `/invitations` and
  accepts or rejects. No email is sent — there is no mail in buhtig — so an
  invitation is an in-app request. Owners can list and cancel them.
- `/api/v1/orgs/*` keeps its shape and is implemented over the plugin's server
  API, so scripts and CI do not have to learn Better Auth's routes. The UI uses
  the same `/api/v1` endpoints.

## Routes

Better Auth mounts at `/api/auth/*` (the whole handler, so future plugins need
no server change). The UI talks to it through `better-auth/client`.

| What | Route |
| --- | --- |
| Sign in | `POST /api/auth/sign-in/username` |
| Sign out | `POST /api/auth/sign-out` |
| Current session | `GET /api/auth/get-session` (200 `null` when signed out) |
| Change own password | `POST /api/auth/change-password` (`revokeOtherSessions: true`) |
| List / revoke own sessions | `GET /api/auth/list-sessions`, `POST /api/auth/revoke-session`, `POST /api/auth/revoke-sessions` |
| Admin: users | `GET /api/auth/admin/list-users`, `POST /api/auth/admin/create-user`, `/set-role`, `/ban-user`, `/unban-user`, `/remove-user`, `/set-user-password`, `/revoke-user-sessions` |

Added under `/api/v1`: `GET|POST /orgs/:org/invitations`,
`DELETE /orgs/:org/invitations/:id`, `GET /user/invitations`,
`POST /user/invitations/:id/accept`, `POST /user/invitations/:id/reject`.

Removed: `GET|POST|DELETE /api/v1/session`, `GET|POST /api/v1/admin/users`.
Kept: `GET /api/v1/user`, `GET /api/v1/users/:name`, `/api/v1/user/tokens*`.

## Server integration

- `src/auth/better-auth.ts` builds the options and the instance from an open
  `Database`. One instance per `AppContext`, reachable as `ctx.auth`.
- **Secret.** Read from `$BUHTIG_AUTH_SECRET`, else a 64-hex-char secret
  generated once and stored in the existing `settings` table. Self-hosting
  needs no env var; rotating the secret signs everyone out.
- **baseURL** is not fixed: it is derived per request, so the binary works on
  any host or port without configuration.
- **Origin checks.** Production trusts exactly the request's own origin (the
  same rule `src/auth/csrf.ts` applies to `/api/v1`). In dev
  (`BUHTIG_DEV=1`, set by `bun run dev` and by `demo`) every origin is trusted,
  so Vite on another port works.
- **Rate limits.** Better Auth's limiter is on for all of `/api/auth/*`
  (100 requests / minute / IP), with sign-in at 10 / 15 min. `/api/v1` writes
  get one in-memory limiter (120 / minute / caller). IPs come from the socket
  unless `BUHTIG_TRUST_PROXY=1`, in which case `X-Forwarded-For` is believed.
- **Reserved names.** The `username` plugin's validator rejects the reserved
  list and anything that is not a valid repo owner name; a database hook
  rejects a username that an org already holds.
- **`requireAuth` and permissions are unchanged.** `src/auth/middleware.ts`
  resolves a caller from, in order: `Authorization: Bearer <pat>`, basic auth
  (git: token or password, verified against Better Auth's credential account),
  or a Better Auth session cookie. `AuthInfo.user` keeps its shape
  (`{ id, username, email, is_admin, created_at }`), with `is_admin` derived
  from the Better Auth role.

## CLI

```
buhtig admin create-user <username> --email <e> --password <p> [--admin]
buhtig admin create-token <username> [--name ci] [--expires 30d]
buhtig admin set-password <username> --password <p>    # revokes their sessions
buhtig admin set-admin <username> [--off]
buhtig admin list-users
buhtig admin delete-user <username>                    # also deletes their repos
buhtig admin backup <file.db>
```

All of them work directly on the data dir with no server running, by building
the Better Auth instance against the same database.

## Web UI

- `web/src/lib/auth-client.ts` — `createAuthClient({ plugins: [usernameClient(), adminClient()] })`.
  It is the only module that imports Better Auth; screens use the hooks in
  `web/src/lib/session.ts`, whose exported shape (`User | null`) is unchanged.
- `/login` signs in with `authClient.signIn.username`. The throttle message
  now comes from a 429 on the Better Auth route.
- `/settings/account` (new): change password, and list and revoke sessions.
- `/admin/users` gains: make or unmake an admin, ban and unban, reset a
  password, delete a user. Destructive actions confirm first.

## Tests

- Unit and integration (`bun test`): sign-in, session, change-password
  revoking other sessions, admin-only enforcement on the admin routes,
  reserved names, sign-up disabled, PAT auth untouched by any of it, git basic
  auth with a password, CSRF on `/api/v1`, and the rate limiter.
- `bun run e2e` replaces its session steps with the Better Auth routes and
  adds: change password, sign in with the new one, an admin resets another
  user's password, a banned user cannot sign in.
