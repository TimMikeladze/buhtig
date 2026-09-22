# Universal search — design

Goal: one query box, everything findable, milliseconds: code, issues, PRs, repositories, users
and orgs, projects, milestones, labels. GitHub-shaped endpoints, GitHub-ish query language.

## The engine: SQLite FTS5, not a service

Bun's bundled SQLite ships FTS5 (verified: trigram tokenizer works in `bun:sqlite`). One
process, one database file we already have — no extra daemon, no external dependency, embedded
in the single binary. Postgres-scale search engines are wrong for a homelab.

Two tokenizers, two indexes:

| Index | Tokenizer | Why |
| --- | --- | --- |
| `search_code` | `trigram` | Code queries are substrings of identifiers (`helloWor` finds `helloWorld`); trigram gives prefix/substring matching and works for any language. Needs ≥3 characters. |
| `search_text` | `unicode61 remove_diacritics 2` + porter | Prose (issues, PRs, comments, repo descriptions, milestones, labels, projects, user/org names) — word tokens, stemmed, BM25-ranked. |

Both are `content=''`-less external tables? No — **contentful FTS5 tables** (the index stores the
text) so deletes and rebuilds are simple, at the cost of disk (fine: a 10M-LOC instance indexes to
a few hundred MB). Rows carry their identity and permission scope as UNINDEXED columns.

## Shape

```sql
CREATE VIRTUAL TABLE search_code USING fts5(
  text, tokenize='trigram',
  repo_id UNINDEXED, path UNINDEXED, sha UNINDEXED, branch UNINDEXED, size UNINDEXED
);
CREATE VIRTUAL TABLE search_text USING fts5(
  title, body, tokenize='unicode61 remove_diacritics 2 Porter',
  kind UNINDEXED,          -- issue|pull|comment|repo|user|org|project|milestone|label
  repo_id UNINDEXED,       -- null for global rows (users, orgs, user projects)
  item_id UNINDEXED,       -- issues.id / repos.id / projects.id / user id / label id / comment id
  number UNINDEXED,        -- issue/PR number, milestone number
  extra UNINDEXED          -- JSON: state, kind, labels, username, visibility…
);
```

One text index for everything non-code keeps ranking comparable across kinds (BM25 on title
boosted via `columnsize`/`bm25(t, 10.0, 1.0)` — title matters 10× more than body) and lets a
bare query return the mixed "best of" list GitHub shows, grouped by kind.

Trigram caveat: queries under 3 characters fall back to `LIKE` on the metadata tables (names,
numbers) and return no code hits — same limitation GitHub's code search has for short tokens.

## Indexing

**Prose (synchronous, transactional).** Every write path already funnels through services; each
one upserts its FTS row in the same SQLite transaction (`INSERT INTO search_text(search_text,…)
VALUES('delete',…)` then insert — FTS5's delete-insert dance for external ids). An issue row is
written on: create, title/body edit, state change, label change (labels indexed as body text),
milestone set. A deleted user's rows stay (ghost attribution, like issues). Reindex of a row is
idempotent.

**Code (asynchronous, delta).** Code changes on push, and pushes already emit events (the
webhook pipeline proves the seam). The push handler enqueues `{repoId, before, after}`; a
worker:
1. `git diff --name-status before after` (or on first index, list all blobs of the default
   branch tip) — changed paths only.
2. For each path: read the blob; skip when > 512 KiB, binary (NUL in first 8 KiB), or a vendored
   path pattern (`node_modules/`, `dist/`, `*.lock`, `*.min.*`, images).
3. Delete rows `repo_id=? AND path=?`, insert the new text keyed by the default branch's blob.
   Index tracks one line of development per repo — the default branch — which is what GitHub
   does by default too. `branch` stays for a future per-branch opt-in.
4. Repo deletion cascades: delete `repo_id=?` rows (the repos FK cascade can't reach FTS, so the
   delete-repo path does it explicitly).

Debounced (one flush per repo per second) so a push of 5 branches is one pass; a queue survives
restarts as a `search_queue` table.

## Query language

GitHub's qualifier syntax, parsed into (free text, filters):

```
crash on save repo:acme/widgets type:issue state:open label:bug author:ana
parseconfig path:src/ language:ts type:code
```

Qualifiers: `type:` (issue, pull, code, repo, user, org, project, milestone, label), `repo:`,
`state:`, `label:`, `author:`, `assignee:`, `milestone:`, `path:` (code prefix filter),
`language:` (from file extension, derived at index time into `extra`), `is:open/closed/merged`,
`number:`. Bare terms go to FTS MATCH (phrases quoted). Unparseable qualifiers become literal
terms — never an error.

## Permissions

The index stores `repo_id`; it never stores "who can see what". At query time:
1. Resolve filter qualifiers to SQL predicates (`repo:` → one id, `state:` → extra JSON).
2. Candidate repo scope: the caller's readable set. At homelab scale this is `permissionFor`
   over the repos table, cached per (user, minute) in memory — public repos are precomputed for
   anonymous. The MATCH runs inside `WHERE repo_id IN (…)`; FTS5 handles the set as a post-filter
   efficiently, and global rows (users/orgs) pass a `repo_id IS NULL` arm.
3. If the readable set is huge (public instance), fall back to per-row permission checks only on
   the ranked top-N (over-fetch 3×, filter, trim).

Private-by-default is what makes this simpler than GitHub's: the readable set is small.

## API

GitHub-compatible plus a universal one:

| Endpoint | Notes |
| --- | --- |
| `GET /search/issues?q=` | issues + PRs (GitHub merges them), all issue qualifiers |
| `GET /search/repositories?q=` | name/description/topics text |
| `GET /search/users?q=` | users and orgs |
| `GET /search/code?q=` | `path:`, `language:`, `repo:`; items: `{repository, path, sha, text_matches:[{fragment}]}` — fragments from the stored text, not a git round-trip |
| `GET /search?q=` | universal: bare query → mixed ranked groups `{repositories, code, issues, users, …}`; `type:` narrows |
| `GET /search/remote?q=&kind=` | the GitHub.com pass-through on its own, for the UI's remote-only mode |

All return `{total_count, items}` like GitHub, keep the existing `Link` pagination, and rank by
BM25 (title-weighted for prose; recency tiebreak via `extra.updated_at`).

## UI

- `/search?q=` grows a Code section (path + fragment, highlighted match) and qualifier-aware
  empty states ("no open issues matching, 3 closed" — the GitHub move).
- The header jump box: exact `owner/repo` still jumps; anything else becomes a live
  (debounced 150 ms) dropdown over the universal endpoint, Enter goes to `/search?q=`.
- `in:code` hint chip in the empty search page.

## Remote search: GitHub.com pass-through

Buhtig is also a GitHub client, so the query box must be able to search GitHub itself. When the
instance has a `github`-kind remote with a token (`remotes` table — the same credential mirrors
use), search fans out to GitHub's own search API and merges the results in.

- **Trigger**: `src:github` in the query ("only GitHub"), `src:here` ("only this instance"), and
  a UI toggle on `/search`. Default when a GitHub remote exists: query both, results kept in
  separate groups; without a remote, local only (no error).
- **Endpoints called** (token from the remote, no other identity sent — no custom headers,
  no referer, exactly GitHub's documented `Accept: application/vnd.github+json`):
  `/search/repositories`, `/search/code`, `/search/issues`, `/search/users`, with the same
  qualifier string passed through after local qualifiers are stripped (`src:`, `repo:` mapped to
  `repo:owner/name` as GitHub expects).
- **Shape**: every remote item is normalized to the local item shape plus `source: "github"` and
  `html_url` pointing at github.com; local items get `source: "here"`. Ranking is **not** blended
  — GitHub's relevance score is not comparable to local BM25, so results render as parallel
  groups (Repositories · here/github, Code · here/github, …) with GitHub capped at its page size.
- **Cost control**: responses cached per (query, kind) for 60 s in memory; `X-RateLimit-Remaining`
  is tracked per remote and search skips the fan-out (with a "rate-limited, showing local
  results" notice) under 10 remaining rather than burning the quota; failures degrade the same
  way — remote search never fails the request.
- **Permissions**: local filtering applies to local rows; GitHub results are whatever the
  remote token can see on GitHub. That is the client contract: the token is the user's GitHub
  identity, so GitHub-side visibility is GitHub's own.
- **Anonymous users** never trigger fan-out (the token is an instance secret): GitHub results
  only for signed-in users when the operator enabled the remote for search
  (`BUHTIG_SEARCH_REMOTE=0` opts out).

## Operations

- `buhtig search reindex [--repo owner/name]` — rebuilds from the tables and default-branch
  blobs; startup runs it automatically when the FTS schema version bumps (a `settings` key).
- `GET /api/v1/admin/search/stats` — row counts per kind, queue depth, last flush.
- Index size budget: ~4× the indexed text (trigram). The 512 KiB/blob and vendored-path caps
  keep lockfiles and binaries out.

## Build order

1. Migration + prose indexing in the issue/label/milestone/project/repo/user write paths
   (replaces the current `LIKE` `searchIssues`/`searchRepos`/`searchOwners`).
2. Qualifier parser + the five endpoints, permission-filtered.
3. Code delta indexer on the push path + `search_code` queries + fragments.
4. UI: code section, live dropdown, jump-box fallback.
5. Remote fan-out (GitHub client mode) + UI toggle and grouped rendering.
6. Reindex CLI + stats; docs.

## What this design deliberately does not do

Per-branch code indexes (default branch only), regex search, symbol/AST awareness, snippet
ranking by proximity, blended cross-source ranking, and vector/semantic search (an embedding
column is a natural future addition to `search_text`, but it is not needed for GitHub parity).
