# Workflow and action metadata

Reusable workflows use the same remote reference parser as actions. Owner and repository names cannot contain path separators or relative-path components. Refs cannot contain traversal, empty components or leading options. `fetchRepoAtRef` validates these fields itself before checking the cache or constructing an upstream URL, so direct callers have the same boundary.

The server reads reusable workflow metadata from the requested commit's Git tree. Remote refs resolve to a commit before entering the SHA-keyed action cache; the cache directory's pinned SHA selects the tree. Changing a checkout file or replacing it with a symlink does not change the workflow source. A committed workflow symlink is rejected. Local reusable calls read the triggering repository's pinned commit and retain the existing workflow parser, inputs, secrets and expansion behavior.

Each workflow metadata blob is limited to 1 MiB before its contents are collected or parsed. Invalid references fail planning without reading a host file or copying its contents into the recorded planning error.

## Local and fetched action definitions

Local actions must resolve inside the checkout, including the directory separator when comparing paths. Fetched action definitions must remain inside the action cache. Both `action.yml` and `action.yaml` require bounded regular files of at most 1 MiB; metadata reads reject symlinks in every untrusted directory component and in the final filename. Ordinary nested actions and composite actions remain supported.

The shared `readConfinedText(root, relativePath, maxBytes)` reader canonicalizes its trusted root, opens without following untrusted links and checks the opened descriptor. It rejects FIFOs without waiting for a writer, rejects nonregular files, checks size before allocation and counts bytes during reading so concurrent file growth cannot bypass the limit. It closes descriptors on success and failure.

Linux uses directory descriptors through `/proc/self/fd`; `/proc` must be mounted. macOS uses `O_NOFOLLOW_ANY`, which applies to all components in one open operation. Other operating systems fail these reads explicitly. Resolving the trusted root supports macOS temporary paths whose `/var` prefix points to `/private/var`.

## Verification

```sh
bun test test/actions-metadata-security.test.ts test/actions-files.test.ts test/actions.test.ts test/actions-reusable.test.ts
```

Before the fix, five focused regressions failed: a temporary synthetic host-file key appeared in a planning error; modified checkout metadata changed a pinned remote workflow; direct fetch calls accepted invalid cache identities; sibling-prefix local action paths escaped the checkout; oversized action definitions reached YAML parsing. The corrected tests pass alongside local nested workflow and composite action coverage. The confined reader was also exercised in an isolated Linux Docker container with networking disabled.
