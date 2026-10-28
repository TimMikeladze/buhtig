# Workflow security boundary fixes

Fix the three findings selected by the user: workspace escapes in `hashFiles`, CODEOWNERS rename bypasses, and environment mutation through stdout commands.

## Approach

Keep the existing expression parser and synchronous evaluator for metadata. Runtime conditions resolve `hashFiles` asynchronously through confined file descriptors, so filesystem work does not block runner heartbeats or cancellation. A condition shares limits of 8 MiB per file, 32 MiB total input, 10,000 directory entries, 10,000 file reads, depth 64, 64 hash calls, and a five-second deadline. Reject absolute/parent patterns, matched symlinks and special files; never traverse symlink directories. Preserve sorted, deduplicated SHA-256 hashing and empty-match behavior.

For renamed files, require approval independently for the old path's owner group and the new path's owner group. Preserve existing checks for other changes and current-head approvals.

Disable `set-env` and `add-path` stdout commands. They must never mutate later steps. Keep environment files, output handling, masking, and other supported commands working.

## Constraints

Use synthetic local fixtures. No dependency changes, deployment or live-data operations. Implementation started on a fix branch from the clean `79663c3` baseline with 826 passing tests, typecheck, build, and 40 compiled e2e checks. Integrate the selected fixes into `main` and push `origin/main`. Keep other review findings outside this fix.

The user selected the concrete fixes and requested execution. Additional design approval and a worktree consent question are unnecessary for these reversible edits.

## Implementation plan

- [x] Confined hashing: add failing regressions for traversal, links, special files, byte/count limits and cancellation. Add async runtime expression evaluation backed by the existing descriptor confinement helpers. Verify normal hashes, unmatched patterns, job conditions and cancellation.
- [x] Rename approvals: add failing HTTP/gate regressions for renaming a protected file and a self-protected CODEOWNERS file, including distinct old/new owners. Check both paths while retaining separate owner groups.
- [x] Stdout commands: add failing two-step regressions for logged text changing environment/PATH. Disable both commands and verify environment-file replacements and supported commands.
- [x] Integration: update README, independently review the diff, run focused tests, full tests, server/web typecheck, production build, compiled e2e and diff checks. Record results here.

CODEOWNERS and stdout command changes can run independently in parallel with confined hashing. Their implementers own disjoint tests and source hunks; the main worker owns integration and README.

## Verification

Rename regressions first reported three passes and three failures: both HTTP merges accepted zero approvals, and a destination approval alone satisfied the rename gate. The fixed rename/protected-review/parity suites passed 22 tests with 241 assertions.

Stdout command regressions first reported two passes and two failures: logged text changed the next step's environment and executable search path. Both commands now fail the job before mutation. The command/executor/limits suites passed 65 tests. Environment files, masks and outputs remain supported.

An independent combined run of rename, command, protected-review and executor tests passed 64 tests with 310 assertions.

The original hashing regression failed because synchronous evaluation performed workspace I/O. The hash suite now passes 19 tests, including a 64-call success control and a 65-call rejection. Hash/executor/build/runner/command compatibility suites passed 90 tests. Async evaluation replays only pure expression work; resolved calls are cached by ordinal, so replay does not consume extra file or call budget. Short-circuited calls do not access the filesystem.

Patterns also have limits of 255 arguments per call, 4,096 characters per pattern and 16 KiB combined UTF-8 text per call. Directory-entry and depth quotas include unmatched paths. Cancellation/deadline rejection is prompt; an outstanding kernel filesystem operation can finish later, after which its descriptors close without starting further reads. Workspace roots and their parent paths are operator-owned; confinement rejects symbolic links within them and preserves ordinary hard-linked regular files.

Independent review approved all three selected fixes with no Critical or Important findings and passed all 29 new tests with 110 assertions. Minor coverage gaps remain for cancellation after a file opens, eventual descriptor closure, live deadline expiry during pending I/O, and a hashing-specific subdirectory replacement. Existing shared-helper race coverage and descriptor cleanup were reviewed; host-process isolation and privileged mount changes are outside this fix.

The first full run reported 854 passes and one timeout in the pre-existing workflow-discovery file-count test at its five-second limit. Its isolated suite then passed all 17 tests; the same case completed in 2.66 seconds. The full rerun without concurrent build/e2e work passed, with that case completing in 3.01 seconds. No source or test change was made for the transient timeout.

| Check | Result |
| --- | --- |
| `bun test` | 855 passed, 0 failed; 3,852 assertions across 84 files |
| `bun run typecheck` | Server and web passed |
| `bun run build` | Passed; compiled binary embeds 485 web assets and the source stub was restored |
| `bun run e2e` | Passed all 41 steps, including a compiled multi-hash Actions condition |
| Independent review | Approved the three selected fixes; no Critical or Important finding |
| `git diff --check` | Passed |

All three selected fixes are implemented. The integration target is `main`; both earlier security-fix branches are already included in its history. Existing web chunk-size warnings remain. No deployment, live-data operation, dependency update or schema change was performed.
