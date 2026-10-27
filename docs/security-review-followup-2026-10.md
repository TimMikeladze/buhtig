# Security review followup implementation plan

> **For agentic workers:** Use `superpowers:executing-plans` and independent subsystem workers. Prove each fix with a failing regression before implementation.

**Goal:** Fix the five security blockers and five operational defects explicitly listed in the user's followup request.

**Architecture:** Validate executable inputs at Docker and Git boundaries; keep ambient host credentials and filesystem reads outside workflow control. Serialize mirror and repository storage transitions, and keep backup read-only on the source.

**Tech Stack:** Bun, TypeScript, SQLite, Hono, Git, Docker.

**Spec:** The user request names Docker action option injection, runner environment leakage, runtime-file symlinks, reusable-workflow traversal, mismatched mirror hydration URLs, backup-triggered migrations, unmigrated CLI storage, concurrent storage transitions, partial mirror removal, and failed-service cleanup.

## Constraints

- Preserve all existing security work and the pre-existing dependency changes on `fix/security-boundaries`.
- Keep supported Docker actions, explicit workflow environments, reusable workflows, public/private mirrors, offline CLI use and backups working.
- Use temporary test data and local fixtures only. No deployment, live-data migration, publication or commits are required.
- Update affected documentation and run typecheck, the full test suite, production build, compiled e2e and diff checks.
- Review both the direct reported paths and alternate callers of each shared boundary.

## Review focus

- Option-like image names and following arguments must never become Docker daemon flags.
- Default Docker steps must not receive ambient runner secrets; unsafe host mode may retain its documented environment behavior.
- Runtime and action/workflow metadata reads must reject symlinks or escapes without a check/open race, blocking FIFO reads, or unbounded allocation.
- Reconfiguration, sync, hydration and removal must use one checked mirror destination and preserve usable data after unlinking.
- Storage recovery must serialize across processes, re-read state after locking, release on process exit, and leave backups independent of migrations.

## Task 1 Runner boundaries

- [x] Add failing real-Docker regressions for image option injection, host environment leakage, runtime-file symlinks and partial service-start failure.
- [x] Validate image references and terminate option parsing on every Docker run path; preserve legitimate image/tag/digest references.
- [x] Build an explicit Docker environment and use no-follow regular-file reads for runtime channels.
- [x] Stop backend resources after failed preparation and all execution exits; update runner documentation and run focused tests.

## Task 2 Workflow and action metadata

- [x] Add failing reusable traversal and symlink regressions using synthetic files outside caches, plus legitimate local/remote workflow cases.
- [x] Validate remote references centrally and read reusable workflow contents from the pinned Git object rather than host paths.
- [x] Confine local/action metadata reads to their intended repository and preserve normal nested action resolution.
- [x] Run reusable/action tests and update their security documentation.

## Task 3 Mirror lifecycle

- [x] Add failing stale-remote hydration, concurrent reconfiguration and unhydrated removal regressions against local Git fixtures.
- [x] Fetch the validated URL directly and serialize sync/hydrate/reconfigure/remove transitions per repository.
- [x] Hydrate before unlinking a partial mirror, remove promisor configuration after success, and retain the mirror on failure.
- [x] Adapt API/CLI callers to asynchronous lifecycle operations; run mirror/network tests and update documentation.

## Task 4 Storage and backup

- [x] Add failing backup-preservation/restore, standalone legacy CLI and concurrent storage initialization/publication regressions.
- [x] Serialize filesystem storage transitions across processes using a separate SQLite advisory lock transaction, with bounded asynchronous contention waits and crash-safe lock release.
- [x] Re-read journals and filesystem state under the lock. Keep Git preparation outside the publication lock.
- [x] Back up the existing source database through a read-only connection without running any migrations; use shared storage initialization for repository-consuming CLI commands.
- [x] Run storage/admin/CLI regressions and update backup and migration documentation.

## Task 5 Completion audit

- [x] Inspect every changed boundary and verify each of the ten requirements against regression evidence.
- [x] Obtain an independent review and fix confirmed material gaps.
- [x] Run `bun run typecheck`, `bun test`, `bun run build`, `bun run e2e`, and `git diff --check`.
- [x] Record final verification and any operational changes needed before deployment.

## Progress

Baseline for this followup: 589 tests and typecheck pass. The preceding read-only review reproduced all ten findings with local temporary fixtures. All five tasks are complete. All ten requested findings and the two related findings from independent review are fixed and verified.

Focused verification: all twelve Actions suites passed (133 tests, 522 assertions); mirror/network lifecycle checks passed (36 tests); storage/admin/CLI/lock/identity checks passed (35 tests, 346 assertions). Typecheck passed after integration. Final full-suite, build, e2e and independent review results are recorded below.

Independent review confirmed an adjacent Dockerfile escape: `runs.image` could select a host file outside the action directory, and Docker parse errors copied its contents into step logs. This is included in the runner fix: retain the workspace/cache as the trusted root, copy the build context into a private temporary snapshot with confined reads, and feed a bounded regular Dockerfile snapshot to Docker over stdin. Cover traversal, symlink/FIFO inputs, action-root replacement and ordinary binary COPY builds.

First integrated verification passed: 629 tests / 2,767 assertions across 58 files, typecheck, production build, compiled e2e (40 steps) and diff checks. All checks were repeated after the Dockerfile and mirror refinements; the final results are below.

Independent review also reproduced a partial-to-full mirror transition that reported success while old blobs remained absent. Include this lifecycle case: full-mode transitions must hydrate/verify existing objects, and checked read preparation must retain a retry path after failure.

Final independent review found no remaining confirmed Important/Critical findings in scope. It independently reproduced the Docker root-swap rejection and successful partial-to-full mirror reads. Accepted operational assumptions: Docker timeouts tear down the job runtime; unsafe host mode retains ambient environment; confined reads support Linux/macOS; Darwin directory enumeration is bounded and copied contents always require separate confined descriptor opens.

Final focused runner/snapshot integration: 54 tests / 207 assertions across six files; isolated Linux confined-read/snapshot checks: 9 tests / 14 assertions, networking disabled and source mounted read-only. Mirror/network followup: 39 tests / 150 assertions. All passed; typecheck and diff checks passed.

## Final verification

- `bun test`: 649 passed, 0 failed, 2,826 assertions across 60 files (65.09 seconds). Docker-dependent tests ran.
- `bun run typecheck`: exit 0 for server and web TypeScript projects.
- `bun run build`: exit 0; compiled `dist/buhtig` and restored the embedded-assets source stub.
- `bun run e2e`: exit 0, all 40 steps passed against the compiled binary.
- `git diff --check`: exit 0. Fixture container/image inspection found no remaining test resources.

Independent review against the working tree based on `952e4dc` has no remaining confirmed Important/Critical findings within this scope. No deployment, live-data migration or commits were performed.

## Operating changes

Back up the full data directory before opening legacy data with the upgraded server or standalone mirror/search commands. The backup command itself leaves the source schema and storage paths unchanged. Coordinated database/filesystem snapshots or paused writes are still required for matching backups.

Docker execution timeouts stop the job containers, so subsequent steps cannot reuse that runtime. Docker build contexts reject symlinks and nonregular files before ignore rules, omit `.git`, and enforce the documented entry, byte and depth limits. Confined reads require Linux with `/proc` mounted or macOS. See `security-actions-hardening.md`, `security-reusable-workflows.md`, `security-network-hardening.md` and `security-storage-auth.md` for the exact behavior.
