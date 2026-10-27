# Security review fixes implementation plan

> **For agentic workers:** Execute each independent subsystem with the test-driven-development and dispatching-parallel-agents workflows. Preserve all existing work and do not commit or deploy.

**Goal:** Fix the five security findings approved in the production review and the closed-project SQL failure.

**Architecture:** Keep authorization in the existing services and pass the current viewer through project reads and mutation responses. Scope job concurrency to a repository, require current eligible reviews for the current pull head, and read CODEOWNERS from the captured base commit. Configure secure cookies explicitly for production/proxy operation while preserving local development and demo sign-in.

**Tech stack:** Bun, TypeScript, Hono, SQLite, Better Auth, Git.

**Spec:** The user's six approved fixes in this conversation: project option ownership, private issue metadata, repository-scoped job concurrency, current PR approvals and base-commit CODEOWNERS, secure deployment cookies, and bound closed-project timestamps.

## Constraints and review focus

- Preserve the existing uncommitted security work, public/private repository permissions and the current API response types.
- Never return a private linked issue's title, repository name, number or state to a viewer who cannot currently read it, including mutation responses and permission revocation.
- Keep same-repository concurrency cancellation working; equal groups in other repositories must neither block nor cancel jobs.
- An eligible approving reviewer must still exist, be unbanned, retain write access and have reviewed the current head. CODEOWNERS must use the PR base commit, including nondefault branches.
- Keep HTTP development/demo sessions usable; deployed Docker/Fly sessions must carry Secure without relying on library defaults.

## Tasks

### Projects and closed-project edits

Files: `src/services/projects.ts`, `src/api/projects.ts`, `test/projects.test.ts` and/or a focused security regression file.

- [x] Add and run failing HTTP regressions for cross-project option PATCH/DELETE, private linked issue reads and mutation responses, permission revocation, and repeated edits/close operations on a closed project.
- [x] Check field ownership before option updates/deletes. Thread the viewer into project/item serialization and omit unreadable issue items. Bind `closed_at` as data while preserving its first close time.
- [x] Run the project suites and retain authorized item/option behavior.

### Job concurrency

Files: `src/services/runners.ts`, focused runner/concurrency regression tests.

- [x] Reproduce cross-repository cancellation and blocking with equal group names.
- [x] Restrict active group lookup to the current job's repository through its workflow run.
- [x] Verify different repositories remain independent and same-repository cancellation/blocking still works.

### Protected merges

Files: `src/services/pulls.ts`, `src/services/codeowners.ts`, focused review/protection regression tests.

- [x] Reproduce stale-head, revoked/banned reviewer and nondefault-branch ownership failures.
- [x] Count only eligible current-head reviews consistently in merge gates and PR summaries; read CODEOWNERS from `baseSha`.
- [x] Verify unchanged-head approvals, current code owners and same/cross-repository PRs.

### Deployment cookies

Files: `src/auth/better-auth.ts`, `Dockerfile`, `fly.toml`, focused authentication regression tests.

- [x] Reproduce missing Secure under production proxy configuration in a fresh process without NODE_ENV.
- [x] Explicitly configure secure cookies for deployed/proxy requests and production mode; set NODE_ENV=production in deployment examples. Preserve dev/demo and direct HTTP local operation.
- [x] Verify sign-in/session use behind a proxy and local development/demo sign-in.

### Integration and documentation

- [x] Document the changed permissions, approval policy and cookie defaults in README and this plan.
- [x] Run focused regressions, typecheck, the full suite, build, compiled e2e and `git diff --check`.
- [x] Review the final changes independently and resolve material findings. Record exact results and remaining limitations without deploying or modifying live data.


## Regression evidence

Project regressions failed first: seven failures reproduced cross-project option writes, private linked issue reads and mutation responses, permission revocation, and the closed-project SQL error. Project suites then passed: 12 tests, 127 assertions.

Job concurrency regressions failed first: the cross-repository blocking and cancellation cases failed while same-repository controls passed. Runner, reusable workflow and concurrency suites then passed: 20 tests, 116 assertions.

Protected-review regressions failed first: nine failures reproduced stale/revoked reviews, immediate fork review capture, and wrong-base CODEOWNERS behavior. The new suite then passed 11 tests with 153 assertions; existing pull/protection/parity suites passed 27 tests with 176 assertions.

Fresh-process cookie regressions failed first: proxy sessions lacked Secure without NODE_ENV; development and demo inherited production secure cookies. After explicit cookie configuration, auth/session/origin/OAuth/demo suites passed 47 tests with 151 assertions.

An independent read-only review found no confirmed Critical or Important finding in the approved scope. It reran all four new regression files: 27 tests passed with 268 assertions. Queue starvation, remote runner URLs, fork publication and runner network egress remain outside these six requested fixes.

## Final verification

| Check | Result |
| --- | --- |
| `bun run typecheck` | Passed for server and web |
| `bun test` | 676 passed, 0 failed; 3092 assertions across 64 files |
| `bun run build` | Passed; compiled `dist/buhtig` with embedded UI and restored the source stub |
| `bun run e2e` | Passed all 40 steps against the compiled binary |
| Compiled binary proxy sign-in with NODE_ENV unset | HTTP 200; session cookie carries Secure and HttpOnly |
| `git diff --check` | Passed |

All six requested fixes are implemented. The earlier build-context race test passed in this full-suite run; its implementation was not changed by these fixes. Existing build chunk-size warnings remain. No schema migration, commit, push, deployment or live-data change was performed.
