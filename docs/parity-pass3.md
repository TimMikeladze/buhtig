# Parity pass 3 — code search, commit statuses, forks, review requests, CODEOWNERS

The last five vital gaps, happy-path ports:

| Feature | GitHub | buhtig port |
| --- | --- | --- |
| Code search | `/search/code` | `git grep -F -n -I` over each readable repo's HEAD, first 30 matches; `/search` page grows a "Code" section |
| Commit statuses | `POST /repos/:o/:r/statuses/:sha`, `GET .../status(es)` | same shape; latest-per-context combined state (failure > error > pending > success) |
| Forks | `POST /repos/:o/:r/forks`, `GET .../forks`, cross-repo PRs | `git clone --bare` + `forked_from_id`; PRs take `head: "owner:branch"`, head objects fetched into the base repo as `refs/pull/n/head` before diff/merge |
| Review requests | `POST/DELETE .../requested_reviewers` | same; a review by a requested reviewer clears their request |
| CODEOWNERS | `.github/CODEOWNERS` + "require review from code owners" | parser (last match wins, dir/basename rules), `require_codeowners` on branch protections, merge gate: each changed file's owner group needs a standing approval |

Divergences, documented: statuses are write-only via the API (no UI); cross-repo PRs re-resolve the
fork's branch tip on read and fetch objects only when it moved; CODEOWNERS matching is GitHub's
common cases (anchored/unanchored, basename, trailing-slash dirs, `*`/`**`/`?`), not the full
gitignore grammar; teams in owners are `@org/slug`.

Still open after this pass: notifications/email, SSH, LFS, discussions, deployment environments,
reactions, wikis, deploy keys, autolinks.
