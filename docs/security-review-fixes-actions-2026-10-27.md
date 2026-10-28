# Actions and gh security review fixes

> **For agentic workers:** Use test-driven development for each subsystem and parallel agents for independent files. Leave the changes uncommitted and do not deploy.

**Goal:** Fix the five findings selected from the production review: fork PR secrets/cache access, unbounded planning/indexing, gh browser request protection, job credential lifetime, and runner queue starvation.

**Spec:** The user's five selected findings in this conversation. Preserve authenticated hosting, current repository permissions, local development, and existing artifact/cache protocols for active jobs.

**Approach:** Keep the fixes at existing trust and resource boundaries. PR workflow jobs use a PR-specific ref for cache writes and derive secret eligibility from the stored head repository. Reject excessive matrix expansion before allocating combinations; bound expanded workflows as well as individual jobs. Index only eligible regular blobs after reading tree sizes, with a cumulative byte budget. gh mode validates Host and browser origins before using its GitHub credential. Every job credential requires a live lease and a maximum six-hour age; completion revokes it, including download capabilities issued to that job. Runner selection filters scope and labels before bounded keyset traversal, retaining needs/concurrency checks.

## Constraints and review focus

- Use synthetic local fixtures only. Preserve existing work; no dependency upgrades, deployment changes, commits, or pushes.
- Fork jobs must receive neither repository nor organization secrets. PR cache writes cannot populate a branch's cache; trusted pushes retain their branch scope.
- Bound products before matrix allocation, including include entries and reusable workflow expansion. Search limits apply before blob reads and across the complete index pass.
- gh mode rejects foreign Host, Origin, cross-site Fetch Metadata and non-JSON writes. Normal local UI requests and supported CLI callers remain usable; unsafe remote binding still needs explicit operator opt-in.
- Expired, completed, cancelled and requeued attempts cannot read, write, clone, or refresh signed URLs with old credentials. Unsupported/blocked jobs and unrelated repositories cannot hide eligible queued work.

## Tasks

- [x] **Fork workflow trust:** Add failing HTTP event-to-run regressions in `test/actions-fork-security.test.ts`; fix `src/services/runs.ts` and any narrowly related trigger code. Cover fork and same-repository PRs, branch cache isolation, and trusted push controls.
- [x] **Planning and indexing bounds:** Add failing regression tests for `src/actions/plan.ts`, `src/actions/reusable.ts`, `src/actions/workflows.ts`, and `src/services/search-index.ts`. Cap matrix and full workflow expansion, check blob metadata before content reads, and preserve ordinary indexing/planning. Record chosen limits here.
- [x] **gh browser boundary:** Add failing tests in `src/gh/security.test.ts`; update `src/gh/server.ts` with explicit allowed Host/origin and request-shape checks. Verify rejected requests cause no upstream operation, including cross-origin text/plain and DNS-rebinding Host cases, while local reads/writes work.
- [x] **Job credentials and queue:** Add failing regressions in `test/actions-job-token-security.test.ts` and `test/actions-queue-security.test.ts`; update `src/services/runners.ts`, `src/api/actions-results.ts`, and `src/api/git.ts`. Revoke completed attempts, enforce lease/age on every credential consumer and signed capability, and traverse scoped queued candidates without a fixed global-prefix cutoff.
- [x] **Integration:** Update README, record red/green evidence, independently review the complete diff, and run focused suites, typecheck, all tests, production build, compiled e2e, and `git diff --check`.

## Verification record

Baseline from the preceding review: 676 tests passed, typecheck/build passed, and compiled e2e passed all 40 steps at `186a5b1`.

Fork regressions failed first: new-event tests showed one pass and three failures; legacy tests showed four passes and six failures. Both repository and organization secrets reached fork assignments, and caches used the base branch. Ten fork tests now pass, including legacy queued/active runs, reruns, unknown identities and captured fork identity with a missing current relation.

Credential and queue regressions failed first: two passes and thirteen failures. The initial fixes passed all nineteen fork/credential/queue tests. A subsequent queue regression caught loss of condition-based skipping for unmatched labels; it failed first and now passes. A signed upload regression caught pre-upgrade branch-cache capabilities surviving PR ref normalization; it failed with HTTP 201 instead of 403 before adding scope validation at the signed blob boundary.

gh security regressions failed first: five passes and twenty-two failures. The complete gh suites now pass 51 tests with 127 assertions, including actual ephemeral/fallback ports and IPv6 loopback.

Resource regressions failed first: eight initial failures, two aggregate discovery failures, three long-name/concurrent-indexing failures, and one shutdown failure. Seventeen resource tests now pass. The shared Git tree reader skips records over 65,536 decoded characters without accumulating them. Indexing serializes per database/repository, tracks debounce per database, and drains before database close; shutdown also awaits the initial full reindex.

Independent review found three material gaps; each was reproduced before fixing. A reusable workflow could amplify 1 MiB of source to approximately 1 GiB across 1,024 calls/leaves; three regressions now enforce separate 8 MiB parse/resolution and leaf payload budgets. Same-repository PR refs did not exist in Git; HTTP fetch regressions failed with code 128 before creation/read/refresh publication was added, including repair of missing legacy refs and retention of closed PR SHAs. SQL label filtering used ASCII-only case conversion; a Unicode label regression failed before restoring JavaScript matching for non-ASCII candidates. No material review finding was deferred.

Final focused checks: fork/pull/protection/network/parity suites passed 65 tests; resource/planning/reusable/metadata suites passed 81 tests; credential/queue suites passed after Unicode and push-context controls.

The first full integration run reported 753 passes and one failure: the demo's complete ref-list assertion omitted the newly published pull refs. Its expected list now includes those refs. The run also exposed workflow recording still using the database after shutdown; a new paused-I/O regression failed before making `RunRecorder.stop()` drain accepted events. The demo, indexing and recorder shutdown suites then passed 37 tests with 136 assertions.

The second full run reported 754 passes and one existing context-copy race-test failure: the filesystem watcher sometimes mutated the source after copying had completed. The regression now awaits a directory swap immediately after the first real destination write and before the next source read. The nine context-copy tests passed in three consecutive processes without changing production snapshot code. The final complete suite passed after this deterministic test correction.

Ruling: Apply PR ref/trust normalization to legacy reads and reruns without modifying stored history. Unknown identities fail closed. Pre-upgrade signed cache uploads must also match the normalized run scope; otherwise an old capability could still write to a branch cache.

Ruling: Matrix limits are 256 combinations per job and 1,024 jobs across an expanded workflow. Index input is capped at 512 KiB per regular blob, 32 MiB and 20,000 reads per repository pass. Workflow discovery is capped at 1 MiB per regular file, 8 MiB and 128 files per commit. These limits bound allocation before planning and blob processing; they intentionally omit excess code from search and report excessive workflows as failed diagnostics.

Ruling: Reusable expansion has separate 8 MiB cumulative source/parsing and emitted job workflow-content budgets, counting the root once in each. Repeated calls are charged before parsing, and each called matrix leaf is charged before allocating its job record. These bounds prevent valid small commits from multiplying metadata into gigabytes of queued payload.

## Final verification

| Check | Result |
| --- | --- |
| `bun test` | 755 passed, 0 failed; 3,390 assertions across 70 files |
| `bun run typecheck` | Server and web passed |
| `bun run build` | Passed; compiled binary embeds 485 web assets and source stub was restored |
| `bun run e2e` | Compiled binary passed all 40 steps |
| `git diff --check` | Passed |
| Background shutdown errors in final test log | No closed-database, indexing or workflow-recording errors |

All five selected findings are fixed. Independent review's three material findings were reproduced and corrected. Existing build chunk-size warnings remain. Changes are local and uncommitted on `fix/actions-security-review-2026-10-27`; no deployment, push, dependency update, schema change or live-data operation was performed. Existing branch caches were not purged, and other findings from the broader production review remain outside this selected scope.

Ruling: Work in the existing shared checkout on `fix/actions-security-review-2026-10-27`, with disjoint file ownership for agents. A separate checkout is unnecessary because the starting working tree is clean and this task has no external integration step.
