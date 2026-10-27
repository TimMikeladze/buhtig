# Search and release access

Local repository, issue and code search checks current repository permissions for every query. A `repo:owner/name` qualifier narrows the readable results; it cannot grant access to a private repository. Organization membership, team grants and collaborator changes take effect on the next search request without a cached authorization window.

Draft releases are visible to repository writers and administrators. Readers and anonymous callers receive published releases only. Draft lookup by release ID or tag and draft asset downloads return 404 for those callers. Publishing a draft exposes its metadata and assets through the existing release endpoints. Archiving a repository preserves the existing writers' ability to read drafts while continuing to reject writes.

Release asset uploads require write access before reading the request body. Each request streams to a temporary file with a 64 MiB limit, including chunked requests without Content-Length. Oversized uploads return 413; rejected or interrupted uploads leave no asset row or partial file. Only completed uploads are loaded into a bounded SQLite blob and committed. Temporary upload files are removed after success or failure.

Run the access regressions with:

```sh
bun test test/search.test.ts test/releases-visibility.test.ts test/parity2.test.ts
```
