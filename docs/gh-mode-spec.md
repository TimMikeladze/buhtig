# gh mode — buhtig as a pure GitHub client

## What

`buhtig gh` starts a server that serves the normal buhtig web UI, but every
`/api/v1` call is answered live from `api.github.com` with your GitHub token.
No local database, no users, no sign-in: the token **is** the session. Your
GitHub repos, code, issues and PRs in the buhtig UI, on localhost.

## Token

`--token <t>`, else `$GH_TOKEN`, else `$GITHUB_TOKEN`, else `gh auth token`
(run once at startup; failure is a startup error). Startup validates the token
with `GET /user` and prints who you are.

## Shape

- New module `src/gh/`: `client.ts` (api.github.com fetch wrapper + error
  mapping), `map.ts` (GitHub JSON -> buhtig shapes), `server.ts` (Hono app).
- New CLI command in `src/cli.ts` (`gh`), own start in `src/gh/server.ts`
  reusing the web-asset serving (`resolveWebAssets`, SPA middleware), port
  picking, and graceful shutdown from the existing server.
- No DB, no Better Auth, no git smart HTTP, no webhooks/runners/actions.
- Auth model: every request is the token's GitHub identity. `GET /api/v1/user`
  returns the mapped GitHub user, so the UI's session check passes and
  `/login` is never shown. Unsupported routes 404 with the standard error
  body.

## Endpoint map (buhtig path -> GitHub path)

| buhtig | GitHub | Notes |
| --- | --- | --- |
| GET /user | GET /user | mapped to buhtig `User` |
| GET /user/repos | GET /user/repos?affiliation=owner,collaborator,organization | |
| GET /users/:n, /users/:n/repos | same | |
| GET /orgs | GET /user/orgs | |
| GET /orgs/:o, /orgs/:o/repos, /orgs/:o/members | same | |
| GET /repos/:o/:r | GET /repos/:o/:r | permission from `permissions` |
| GET branches, tags | same | tags need ref lookup for commit sha |
| GET commits, commits/:sha | same | sha/path/page passthrough |
| GET tree/* | GET /repos/:o/:r/contents/<path>?ref= | dir -> tree, file -> blob; subdir listings via contents API |
| GET paths/* | GET /git/trees/<sha>?recursive=1 | resolve ref first |
| GET raw/* | contents API, media types | passthrough bytes + content type |
| GET compare/* | GET /compare/:base...:head | |
| issues: list/get/create/update/close/reopen, comments list/create/update/delete | GitHub issues API | filter passthrough |
| pulls: list/get/create/update/close/reopen, files, commits, reviews (list/create), comments, merge | GitHub pulls API | merge supports merge/squash/rebase (rebase allowed here) |
| labels list/get | same | label writes pass through too |

Not mapped (404): admin, invitations, teams, tokens, collaborators,
settings (branches/hooks), protections, actions, runners, mirrors,
federation, git push. The UI's settings/admin pages will show their 404s —
fine for a personal client.

Pagination: page/per_page forwarded; GitHub's `Link` header passed through
(same format the UI already parses).

## Verification

- `src/gh/map.test.ts`: fixture-based mapper tests.
- `src/gh/server.test.ts`: app-level tests with a fake upstream (fetch
  mock), covering user, repos, tree, issue, PR merge, error mapping.
- `bun test`, `bun run typecheck`, `bun run build`, then run `./dist/buhtig gh`
  and curl `/api/v1/user`.
