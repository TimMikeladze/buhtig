# buhtig — gap analysis (2026-09-20)

State at the time of writing: `bun test` 295 pass, `bun run typecheck` clean,
`bun run build` produces `dist/buhtig`, `bun run e2e` 35/35. Nothing was
missing against `docs/spec.md` or `docs/ui-spec.md`. What follows is what is
missing for a team to actually run this.

## Blockers (v0.3 fixes them — see docs/auth-spec.md)

| Gap | Was | v0.3 |
| --- | --- | --- |
| No password change, anywhere | `users` table, argon2id, create-only | Better Auth `change-password`, `set-user-password` |
| No admin user management beyond create | `GET/POST /api/v1/admin/users` | Better Auth admin plugin: list, create, set role, ban, remove, reset password, revoke sessions |
| No session revoke | `sessions` table, no API | Better Auth `list-sessions`, `revoke-session`, `revoke-sessions` |
| No repo rename or transfer | `PATCH /repos/:o/:r` took description, visibility, default_branch | `name` is patchable; `POST /repos/:o/:r/transfer` moves the repo and its bare dir |

## Security

- **Webhook SSRF.** `checkUrl` validated scheme and length only, so any repo
  admin could aim a hook at `169.254.169.254` or an internal host. v0.3 blocks
  loopback, private, link-local, CGNAT and unique-local targets, resolving the
  hostname first; `BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1` opts back in (the demo and
  the tests set it, since their receivers are on 127.0.0.1).
- **Rate limiting only on login.** v0.3 rate-limits every `/api/auth/*` route
  through Better Auth (with a tighter rule on sign-in) and every `/api/v1`
  write through one in-memory limiter.
- **Proxy header trust.** The old login throttle keyed on `X-Forwarded-For`
  unconditionally, so a header spoof reset the counter. v0.3 trusts forwarded
  headers only when `BUHTIG_TRUST_PROXY=1`.
- **No audit log.** Still missing; deliberately out of v0.3.

## Ops

| Gap | v0.3 |
| --- | --- |
| No CI | `.github/workflows/ci.yml`: typecheck, test, build, e2e on push and PR |
| No LICENSE | MIT |
| No container or deploy story | `Dockerfile` (distroless-ish, git installed) and an Operating section in the README |
| No backup story | `buhtig admin backup <file>` (SQLite `VACUUM INTO` plus a repos tarball hint) documented in the README |
| No request logging | One line per request; `BUHTIG_LOG=none` silences it |
| No version anywhere | `/healthz` returns `{status, version}`; `buhtig --version` |
| Repos never repacked | `git gc --auto` after a push that changed refs |

## Product gaps still open after v0.3

Search, notifications and email, editing files in the browser, line comments on
diffs, forks, SSH, OAuth/SSO, CI/Actions, LFS. Search is the one that bites a
real team first.

## v0.4 closed the replication gap instead

v0.3 could host repos but could not *get* them: every repo started empty, an
instance was an island, and using buhtig in front of GitHub meant a manual
`git clone --mirror` and a cron job. v0.4 makes replication first-class —
mirrors (full, minimal, proxy), named remotes with write-only tokens,
pull-through caching on clone, `/.well-known/buhtig` and
`/api/v1/federation/repos`, and a `buhtig mirror` CLI. `docs/federation-spec.md`
has the design.

Still open there: push mirroring (buhtig to an upstream), replication of issues
and pull requests (only git data moves), signed instance-to-instance
federation, and any UI for mirrors.

## Hygiene fixed in v0.3

`.DS_Store` files were tracked; `.gitignore` still named the pre-rename
`bunhub-*` paths; `package.json` said `0.1.0` while the docs said v0.2.
