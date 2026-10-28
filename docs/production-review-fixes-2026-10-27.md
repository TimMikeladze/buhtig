# Production review fixes

> For agentic workers: use systematic debugging and test-driven development. Independent subsystems may run in parallel with disjoint file ownership. Preserve the existing working tree. Do not commit, push, deploy, or change live data.

**Goal:** Fix the defects reproduced in the preceding production-readiness review.

**Spec:** The review and the user's instruction to fix it in this conversation.

**Approach:** Enforce repository privacy at the service boundary, fence runner reports by job attempt, separate public URLs from internal callbacks, bound runner logs and total job execution, make Docker networking fail closed, and account for stored blobs through deletion and reconciliation. Keep supported trusted execution available through explicit operator configuration.

## Constraints

- Work in the existing checkout because the review includes its uncommitted fixes. Preserve those fixes and tests.
- All regression fixtures use temporary data and local services. Do not send credentials or identifying headers to external services.
- Default Docker jobs and sibling actions have no network. Services or network-enabled workflows require an explicit trusted-operator opt-in; document that this grants access to the runner's network. Untrusted Dockerfile builds must not bypass this boundary or the job deadline.
- Public runner URLs come from an explicitly validated operator setting, never an arbitrary Host header. Local hooks retain an internal URL.
- Runner writes must identify both the registered runner and the current job attempt. Missing, stale and expired attempt credentials fail closed.

## Review focus

- Multi-level forks and parent visibility changes cannot leave private source published through a fork.
- Retries on the same runner cannot accept a previous attempt's heartbeat, logs, steps or completion; flush logs before completion revokes credentials.
- Huge newline-free or rapid output cannot allocate an unbounded runner buffer, exceed JSON request limits, or stall shutdown.
- The job deadline includes preparation, actions resolution/builds, steps and post steps; cancellation must stop owned processes and Docker resources.
- Artifact/cache deletion and reconciliation preserve live uploads, remove abandoned files and respect aggregate disk budgets.

## Tasks

- [x] **Repository privacy and blob storage:** Add failing HTTP fork-publication and artifact-deletion regressions. Enforce fork privacy through ancestry and permission checks, including descendants after parent changes. Delete artifact bytes through the shared service; reconcile old orphans safely and enforce configurable aggregate Actions storage limits. Own `src/services/repos.ts`, `src/services/artifacts.ts`, `src/api/actions-results.ts`, relevant focused tests.
- [x] **Runner protocol and transport:** Add failing attempt-fencing, external-URL and delayed-log-flush tests. Implement a validated `BUHTIG_PUBLIC_URL`, use it for runner-facing URLs, retain local hook callbacks, require attempt credentials on runner job requests, and bound/retry serialized log shipping. Own `src/config.ts`, `src/server.ts`, `src/api/runners.ts`, `src/services/runners.ts`, `src/runner-cli.ts`, related new helper modules and focused tests.
- [x] **Execution boundaries:** Add failing resource/deadline/network tests. Bound decoded log lines before masking/shipping, enforce one complete job deadline, cancel actions fetch/build work, and default Docker networking to none with a clearly named trusted opt-in. Own `src/actions/backend.ts`, `src/actions/exec.ts`, `src/actions/actions.ts` and related new helper modules and focused tests.
- [x] **Dependencies and production defaults:** Update only vulnerable `source-map-js` resolution to a patched version and verify `bun audit`. Check that production secrets cannot silently use an encryption key stored alongside their ciphertext. Document new settings and operating requirements. Larger MFA/audit/token-scope/required-check features are a separate scope question while defect fixes proceed.
- [x] **Integration and review:** Review each change against the exploit, integrate protocol/test updates, independently review final boundaries, run focused tests, typecheck, all tests, build, compiled e2e, dependency audit and diff checks. Record exact results and remaining deployment requirements.

## Verification

Baseline: 755 tests passed, typecheck passed, production build passed, compiled e2e passed all 40 steps. Reproduction scripts from the review are under `/tmp/buhtig-readiness-*.ts`; they use synthetic local fixtures only. `bun audit` reports `source-map-js@1.2.1` through `@tailwindcss/node`.

## Decisions and evidence

Ruling: Default Docker execution is offline and uses cached images. Network access, automatic pulls and Dockerfile builds are separate explicit operator opt-ins. A network-enabled runner must execute trusted workflows because that mode can reach its host and private network. Artifact/cache clients inside a Docker job also need network access; the runner's checkout occurs outside that container.

Ruling: Use a validated public origin for advertised URLs and keep the internal hook URL separate. Arbitrary request Host headers never configure runner destinations. Workflow planning and federation discovery use the same public origin as assignments and signed blobs.

Ruling: Production requires an external encryption key. Explicit development/demo configuration permits local key generation per database without relaxing other servers in the same process. Existing keys are not rotated or deleted automatically.

Root regressions: production key validation initially failed three checks; an additional cached-key switch and an explicit development/demo regression failed before their fixes. Workflow planning and federation discovery each failed before their public-origin fixes. These checks now pass. Dependency audit changed from one high-severity `source-map-js@1.2.1` advisory to an empty result after updating the existing lockfile resolution to 1.2.2; no package.json dependency range changed.

Independent review found four additional Important issues. Federation selected SQL-public forks without applying ancestry permissions; a new HTTP regression exposed private metadata before adding permission filtering. The CLI timeout check omitted matrix context; its matrix checkout regression failed before adding the selected leg. Orphan scans could restart the same prefix indefinitely; scheduled scans now retain progress, while manual scans finish and close their iterators. Docker cleanup had no deadline; a stalled-daemon regression failed before adding one idempotent ten-second cleanup budget. All four have failing-then-passing regression evidence.

The first complete integration run reported 816 passes and one failure in an existing artifact API fixture. That fixture inserted a path outside managed storage, which the new deletion guard correctly refused. It now creates separate artifact and cache files through their services and verifies that deleting the artifact removes its bytes while preserving the cache. The focused API suite then passed all eight tests.

Ruling: The default Docker network/pull restrictions are covered by real Docker host-egress tests and a no-pull CLI regression. A late daemon-side creation after client cancellation remains unconfirmed; an unavailable Docker daemon can prevent cleanup despite the bounded wait. This pass does not claim a virtual-machine isolation boundary or infrastructure availability guarantees.

Scope: This pass fixes the reproduced defects and external encryption-key configuration. The optional question about MFA, audit logs, scoped personal tokens and required CI status checks received no answer during implementation; those larger product features remain outside this pass. No production data, deployed service, repository publication or credentials were changed.

The second full run reported 808 passes, three test timeouts and two follow-on errors. The timeouts were the parity setup hook, the Docker host-egress fixture and the 10,002-file scan fixture. All 23 tests in those three files then passed together without production changes. The Docker fixture is being changed to prove host reachability in a trusted control and test the numeric host address under isolation, avoiding DNS retry timing. The scan fixture now creates files in bounded batches, places the orphan strictly after 10,000 yielded files, checks that the first pass leaves it for the next pass, and allows 20 seconds for its filesystem workload. Its eight tests pass, including the strengthened continuation assertion.

The revised Docker fixture passed its numeric-IP egress check in 667 ms and 914 ms and passed all eight network-policy tests. It proves a trusted bridge control can reach the same host endpoint, then verifies both isolated execution paths cannot. Setup, Docker subprocesses, stream captures and cleanup have explicit abort bounds. The 15-second test limit was retained. The third full run uses `caffeinate -i` only to prevent macOS idle suspension during verification; test options are unchanged.


## Final verification

| Check | Result |
| --- | --- |
| Full suite | 817 passed, 0 failed; 3,612 assertions across 79 files in 106.51 seconds |
| Typecheck | Server and web TypeScript projects passed |
| Production build and compiled e2e | Build passed; all 40 end-to-end steps passed |
| Compiled production configuration | Missing key rejected; configured server healthy; federation advertises the explicit public origin |
| Dependency audit and frozen install | No advisories; frozen install made no changes |
| Diff checks | Passed |

All reproduced defects and the four additional Important review findings are fixed and verified. Docker-dependent tests ran against the local daemon. The earlier failed integration runs are recorded above; the final run has no failed tests or unhandled test errors. Existing bundle chunk-size warnings remain. Work is local and uncommitted; no deployment, publication, secret rotation or live-data migration was performed.
