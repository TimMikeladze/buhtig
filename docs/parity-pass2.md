# Parity pass 2 — releases, stars, topics, archived repos, draft PRs, search

Audit against GitHub's REST API after milestones + projects. What this pass closes, and how:

| Feature | GitHub | buhtig port |
| --- | --- | --- |
| Releases | `/repos/:o/:r/releases` + assets | CRUD, `latest`, `tags/:tag`, assets stored as blobs, uploaded `POST .../assets?name=` |
| Stars | `PUT/DELETE /user/starred/:o/:r`, `/repos/:o/:r/stargazers` | same, plus `GET /user/starred/:o/:r` (204/404) for the UI |
| Topics | `GET/PUT /repos/:o/:r/topics` | same; chips in the repo header, editable in settings |
| Archived | `PATCH /repos/:o/:r {archived}` | blocks every write: API (`requireRepo`), git push, PRs, issues |
| Draft PRs | `draft` on create/update + ready-for-review | same; merge gate: a draft cannot merge |
| Search | `/search/repositories|issues|users` | same three, `q=` substring over names/titles/bodies, scoped to what the caller can read |

Still open (documented, not ported): notifications, email, forks (cross-repo PRs), SSH, LFS, discussions,
deployments/environments, reactions, review requests, commit statuses API, code search, gists, wikis, pages,
packages, deploy keys, autolinks, CODEOWNERS, signing/GPG. Most are transport-scale or hosted-service features;
forks and notifications are the two that would change the data model next.

Notes:
- A release's tag is resolved from the repo's refs; a missing tag is created as a lightweight tag on
  `target_commitish` (a branch name or sha).
- Search is substring (`LIKE`), server-side, permission-filtered — no index. Fine at homelab scale.
- Assets live in SQLite (`BLOB`); an artifact store already exists for Actions, but releases are few and small.
