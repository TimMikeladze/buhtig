# Repository storage and identity

Bare repositories live at `<data>/repos/.by-id/<repository id>.git`. The database ID determines the filesystem path; username, display username, organization slug and repository name do not. Rename and transfer update metadata while preserving this path. Deleting a user or organization removes its own repository IDs, never an entire shared owner directory.

## Existing data directories

Opening an existing data directory validates every legacy `repos/<owner>/<name>.git` candidate before moving any files. User and organization name collisions, mismatched display identities, symlinks, missing repositories and occupied destinations stop the upgrade without adopting or overwriting another directory. Repair the reported identity or storage conflict before retrying.

Each move is journaled in SQLite under `repo_storage:<id>` before renaming. A restart resumes the recorded move, including interruption after the rename but before the journal became `ready`. Completed moves are not repeated. Back up the full data directory before upgrading; no deployed data was migrated during development.

The server, standalone mirror commands and standalone search commands use the same storage initialization. Migration and publication acquire `<data>/.locks/storage.sqlite` before inspecting journals or directories. A separate SQLite write transaction serializes these transitions across processes; waiting yields to other requests and stops after two minutes. Process exit releases the lock automatically. The lock file can remain on disk.

`buhtig admin backup <file.db> --data <dir>` opens the existing source database read-only and uses `VACUUM INTO`. It does not initialize authentication, update schemas or move repositories, so it can back up legacy data before an upgrade or repair. The source database must already exist. Copy `repos` and `actions-blobs` as well; stop writes or take a coordinated volume snapshot for a matching database and filesystem backup.

## New repositories and forks

Git initialization or cloning finishes in `repos/.by-id/.staging/<UUID>.git` before a repository row is committed. The row and publication journal commit in one SQLite transaction. Publication renames the prepared directory into its immutable ID path; startup resumes either side of an interrupted publication. Conflicting destinations fail without overwriting files.

An interruption before the database transaction can leave an unreferenced staging directory. Such directories are retained for inspection; startup never adopts them or deletes staging contents broadly. Stop the server and compare staging UUIDs against the `repo_storage:` journals before manually removing orphaned staging data.

## Identity and request boundaries

Profile updates cannot change usernames or display usernames. The database update hook enforces this after Better Auth parses the request, including form submissions. Raw Better Auth organization and admin mutations are rejected; `/api/v1` services enforce namespace, membership and repository lifecycle rules. Sign-in, password changes, session revocation, OAuth and linked-account flows remain available.

Git discovery and RPC share password-check windows: ten failed checks per account and one hundred per IP within fifteen minutes. Checks reserve a slot before hashing. Success refunds that request's IP reservation and resets the account failure count. Tokens are checked first and remain usable when password checks are limited. HTTP 429 includes `Retry-After`.

JSON bodies are limited to 1 MiB of received bytes even with no or misleading Content-Length. The wrapper reads nothing before the handler consumes its stream and cancels unread bodies after a denied request. Malformed or oversized JSON cannot fall back to creating default artifacts, caches or forks. Release and Actions binary uploads use their own streaming limits; Git packs retain the separate 4 GiB request limit.

Run the regressions with:

```sh
bun test test/security-identity.test.ts test/request-limits.test.ts test/repo-move.test.ts test/orgs.test.ts test/admin-users.test.ts test/storage-followup.test.ts test/data-lock.test.ts
```

Followup regressions restore a database backup with repository directories copied before the command, preserve legacy storage even when an upgrade would reject an ambiguous identity, run mirror sync and search reindex against legacy repositories, and initialize or publish the same repository concurrently. Separate-process tests verify lock serialization, release after a killed holder, release after an exception and bounded contention.
