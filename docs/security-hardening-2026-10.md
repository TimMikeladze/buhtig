# Security hardening implementation plan

> **For agentic workers:** Use `superpowers:executing-plans` and independent subsystem workers. Track regression evidence and completion here.

**Goal:** Fix all ten security findings in the supplied production review, preserving Git hosting, authentication, mirrors, Actions, search, and releases.

**Architecture:** Authorize by immutable IDs before resolving storage or credentials. Keep untrusted workflow options, network destinations, request bodies, and signed blob operations inside explicit server-controlled boundaries.

**Tech Stack:** Bun, TypeScript, Hono, Better Auth, SQLite, Git, Docker.

**Spec:** The ten findings in the user-supplied pasted production review: repository identity/storage, qualified search, Docker options, remote credentials/search, cache authorization/signatures, SSRF, replacement refs, Git password throttling, body/storage limits, and draft releases.

## Constraints

- Preserve the pre-existing `package.json` and `bun.lock` dependency updates.
- Change source and isolated test data only; do not operate on deployed data or publish changes.
- Keep each listed feature usable; implement authorization and limits rather than disabling features as a substitute.
- Existing repository directories need a resumable, collision-checked migration to immutable repository-ID paths. Never overwrite a legacy directory or infer ownership from a mutable display name when identities conflict.
- Add regression tests that fail before each fix, update affected documentation, and verify typecheck, tests, build, and compiled-binary e2e.

## Design decisions

Use `repos/.by-id/<repo id>.git` for repository storage. The leading dot cannot collide with a legacy owner name. Repository rename/transfer changes metadata, without moving Git data. On opening a data directory, migrate legacy paths before serving; retain per-repository migration state so an interrupted migration is resumable. Refuse ambiguous legacy ownership instead of adopting another owner's files. Block raw identity/org lifecycle mutations that bypass the application services, while retaining sign-in, session, password, OAuth, and account flows.

Keep credentialed mirrors and remote search available to authorized administrators; ordinary owners can mirror public upstreams without instance credentials. Bind instance tokens to validated origins and paths. Preserve existing public/private repository authorization on every search query and draft lookup.

Docker jobs and services accept a documented allowlist of resource/health options only, with mandatory isolation and resource defaults. Cache reservations belong to the authenticated repository/ref; completed entries are immutable. Signed URLs bind the operation, resource and expiry. Uploads stream to bounded temporary files and commit atomically; authenticate before reading bodies.

Apply a small JSON body limit independently of the Git pack limit. Limit uploads while streaming, including Azure block assembly and ranged cache writes. Normalize IP addresses before SSRF checks and disable server-side Git replacement objects. Git password failures share bounded attempt limits before password hashing.

## Review focus

- Existing and interrupted legacy migrations must preserve repository contents, reject ambiguous paths, and remain safe on repeated opens.
- Every alternate API path must enforce the same authorization: raw auth, qualified search, release ID/tag/assets, cache REST/twirp/blob routes.
- Cross-repository identities and jobs must never access another owner's directory, credential, cache or signed write permission.
- Chunked bodies, misleading Content-Length, Azure blocks and Content-Range must not bypass byte limits or expose partial uploads.
- Normal clone/push, token/session sign-in, allowed Docker options, public mirrors, authorized remote search and published releases must still work.

## Task 1 Repository identity and Git authentication

- [x] Add failing regressions for display-name aliases, raw organization lifecycle changes, legacy migration/collision/restart, and Git password throttling.
- [x] Implement immutable repository paths and update create/fork/rename/transfer/delete/demo and data-directory initialization.
- [x] Restrict raw identity mutations to application invariants; apply Git authentication throttling before verification.
- [x] Run identity, repo move, org/user, demo and Git auth tests; update storage/auth docs.

## Task 2 Search and draft visibility

- [x] Add failing anonymous/outsider tests for qualified private search, permission revocation and draft list/ID/tag/assets.
- [x] Apply readable repository constraints regardless of query qualifiers; restrict draft visibility to writers.
- [x] Verify legitimate owner/public behavior and update affected API docs.

## Task 3 Runner and cache boundaries

- [x] Add failing tests for dangerous Docker options, cross-repo/ref cache writes, finalized writes, wrong-method signatures, expiry and streaming byte limits.
- [x] Enforce the Docker allowlist/isolation and cache ownership, operation, expiry and finalization invariants.
- [x] Stream bounded uploads atomically, check aggregate block/range sizes, authenticate before parsing bodies.
- [x] Run Actions container/storage/runner tests and document supported options and limits.

## Task 4 Network and Git integrity

- [x] Add failing tests for mapped IPv6/private destinations, mismatched remote origins, unauthorized credential use, and replacement/server refs.
- [x] Authorize instance credentials and remote search, scope credentials to approved destinations, normalize SSRF addresses, protect server refs and disable Git replacements.
- [x] Verify public/authorized mirrors and normal protected Git pushes; update network/security docs.

## Task 5 Integration and completion audit

- [x] Add route-specific JSON/body limits and integrate upload limits with server middleware.
- [x] Reconcile worker changes, inspect the full diff and verify all ten requirements against regression evidence.
- [x] Run `bun run typecheck`, `bun test`, `bun run build`, `bun run e2e`, and `git diff --check`.
- [x] Perform a fresh independent review, fix material findings, and record the final verification and any deployment migration requirements.

## Progress

Baseline: 513 tests and 40 compiled e2e checks passed; pre-existing worktree edits were dependency updates only.

All ten findings now have focused regression coverage. Identity/body failures were reproduced before implementation. Search/releases initially had six permission failures, plus separate stale-index and streaming-limit failures. Actions initially had eight boundary failures, plus separate reservation and resource-ceiling failures. Network checks initially had eleven failures, with additional redirect, legacy-credential and response-boundary cases. Focused suites pass; final integration checks remain below.

Independent review found and fixed profile-parser disagreement, eager JSON stream prefetch, IP budgets consumed by successful Git requests, and the repository/fork creation crash window. New Git data is prepared in UUID staging directories, then journaled with the row and published atomically. Uncommitted staging directories are retained and never adopted or broadly deleted automatically.

Final independent review found no Critical or Important issue. Its nonblocking Actions JSON fallback finding was reproduced and fixed: oversized or malformed protocol bodies cannot create default artifact/cache rows. The same failure fallback in optional fork requests was also removed and verified to leave no new repository behind. Empty valid protocol bodies and bodyless fork requests remain supported.

## Requirement audit

| Requirement | Implementation and regression evidence |
| --- | --- |
| Immutable storage and identity lifecycle | `src/git/storage.ts`, `src/services/repos.ts`, `src/auth/routes.ts` and parsed user-update database hook; `test/security-identity.test.ts` checks aliases, raw writes, legacy migration, conflicts, symlinks, publication phases and forks |
| Qualified private search | `src/services/search.ts` intersects every query with current readable IDs; `test/search.test.ts` covers anonymous and outsider qualifiers, immediate revocation and stale rows |
| Docker workflow boundaries | `src/actions/backend.ts` validates options and operator ceilings; real Docker and Redis tests in `test/actions-container.test.ts` verify isolation and legitimate execution |
| Upstream credentials | `src/services/mirrors.ts` requires explicit approved credential scope and checked destinations; `test/network-security.test.ts` covers ordinary owners, legacy rows, origins, paths, remote search, DNS pins and redirects |
| Cache and signed blob authorization | `src/api/actions-results.ts`, `src/services/artifacts.ts`; `test/actions-security.test.ts` covers repository/ref/attempt ownership, concurrency, stale reservation reclaim, method, expiry, lease and finalization |
| SSRF address normalization | `src/services/webhook-url.ts`; mapped IPv6, actual pinned delivery, response byte limits, cancellation and TCP/TLS timeout regressions in `test/webhook-url.test.ts` |
| Protected Git content | `src/services/protections.ts`, forced Git environment and explicit network opt-in; `test/network-security.test.ts` covers replacement/server refs and unchecked network attempts |
| Git password attempts | `src/auth/password-limit.ts`; `test/security-identity.test.ts` verifies shared discovery/RPC failures, successful refunds without erasing other failures, 429 headers and working tokens |
| Request and upload limits | `src/api/body-limit.ts`, `src/api/upload.ts`; `test/request-limits.test.ts`, `test/upload.test.ts` and Actions/release HTTP tests cover actual streamed bytes, body read ordering, partial files, Azure blocks, ranges and no mutation on rejected JSON |
| Draft releases | `src/services/releases.ts`, `src/api/releases.ts`; `test/releases-visibility.test.ts` verifies lists, IDs, tags, assets, writers/readers/anonymous access and permission removal |

Independent final review's parser fix was rechecked separately: 14 focused tests passed with 61 assertions; no remaining review findings. Deployment requires a full data backup before the legacy-path migration and administrator reapproval of existing credentialed mirrors. No deployed data or external application was changed.

## Final verification

| Check | Result |
| --- | --- |
| `bun run typecheck` | Passed, exit 0 |
| `bun test` | 589 passed, 0 failed, 2626 assertions across 52 files |
| `bun run build` | Passed; compiled `dist/buhtig` with embedded UI; generated source stub restored |
| `bun run e2e` | Passed all 40 steps against the compiled binary |
| `git diff --check` | Passed |

The tests ran against temporary data and real Git; Docker/container service regressions also executed. The pre-existing dependency edits were preserved. Work is on `fix/security-boundaries`; no commit, push or deployment was performed.
