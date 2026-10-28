# Branch glob and workflow rerun fixes

**Goal:** Fix the two findings selected by the user: branch-pattern denial of service and incomplete workflow rerun snapshots.

**Approach:** Replace regular-expression glob matching with iterative dynamic programming. Copy the recorded run and job execution metadata when creating a new attempt, retaining the existing fork trust normalization and concurrency policy.

**Constraints:** Preserve the existing dirty working tree. Use local temporary fixtures and existing dependencies. Do not commit, push, deploy, or change live data. Work in the current feature branch because the reviewed implementation includes its uncommitted changes.

## Branch matching

Files: `src/services/protections.ts`, `test/protection.test.ts`, `test/protection-glob-security.test.ts`.

- [x] Reproduce the adversarial pattern in a subprocess with a deadline so the test runner cannot hang. Exercise literal, `*`, `**`, `?`, and slash behavior with hand-checked cases.
- [x] Replace the regex helper with `matchesBranch(pattern, branch)` using O(pattern length × branch length) time and O(branch length) memory. Preserve existing protection behavior and verify push checks against the adversarial pattern.

## Workflow reruns

Files: `src/services/runs.ts`, `test/actions-rerun-security.test.ts`, `README.md`.

- [x] Add failing HTTP regressions for dispatch inputs, narrowed secrets, reusable source/job/matrix identity, declared outputs, and concurrency on rerun. Execute the replay through the actual runner using local fixtures.
- [x] Preserve run inputs and concurrency, and every recorded job execution field. Reset execution state and credentials through new-row defaults. Apply the existing run-concurrency policy to the new attempt. Retain fork trust normalization.

## Review focus

Literal regex characters remain literal. Single stars and question marks do not cross slashes; double stars do. A rerun executes stored source even after the branch changes. Renamed secrets cannot widen to all secrets. Matrix identity, parent dependencies and declared call outputs survive replay. Both waiting and cancelling concurrency behavior remain enforced. New attempts receive fresh IDs and credentials.

## Verification

- [x] Observe the new regressions fail before implementation and pass after each fix.
- [x] Run related protection, reusable, concurrency, runner, fork and API suites, server/web typecheck, full tests, production build, compiled e2e and diff checks. Obtain an independent review of this task's changes and resolve material findings.

## Results

Seven new regressions failed before implementation. The glob subprocess was killed at its two-second deadline. Reruns failed to locate the called matrix job, omitted the renamed secret, and bypassed waiting/cancellation at workflow and job level. After the fixes, the protection and initial security suites passed 19 tests with 167 assertions; server and web typechecking passed.

Independent review confirmed one interaction: applying concurrency to a planning-failure rerun could cancel healthy work after dropping its only diagnostic job. Two added regressions failed first, covering the diagnostic row and legacy empty reruns. Such attempts now remain completed failures with a diagnostic and do not apply concurrency. Other existing scheduler behavior and unrelated security work remain outside this task's changes.

The independent reviewer also compared 30,000 deterministic glob cases against a memoized matcher. No other material finding was reported. All nine new regressions pass, including real HTTP acquisition and execution through the runner, pinned source after a branch change, narrowed secret mappings, parent outputs and both concurrency policies.

| Check | Result |
| --- | --- |
| `bun test` | 826 passed, 0 failed; 3,742 assertions across 81 files |
| `bun run typecheck` | Server and web passed |
| `bun run build` | Passed; compiled binary embeds 485 assets; existing chunk-size warning remains |
| `bun run e2e` | Compiled binary passed all 40 steps |
| `git diff --check` | Passed |

Changes remain local and uncommitted. No deployment, dependency update, new schema migration or live-data operation was performed.
