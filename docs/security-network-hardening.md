# Network credentials and Git refs

Instance remote credentials are available to administrators. Ordinary repository
owners can mirror public repositories without inheriting a configured token.
Selecting a named remote that contains a token requires administrator access.
The mirror CLI operates on the local data directory with explicit credential
authorization.

A credentialed mirror URL must have the configured remote's parsed origin and
stay inside its path. URL userinfo, queries, fragments and encoded path separators
are rejected. Credentials are scoped to the configured URL in Git's HTTP config
and checked again before each synchronization or hydration. Updating a remote's
base URL cannot redirect an existing mirror's token to another destination.
Credential approval is recorded for that mirror's remote, base URL and upstream
URL. Existing mirrors from before this change fetch without instance credentials
until an administrator reapplies their mirror configuration. Public upstreams
continue to work; private upstreams need that administrator approval. Changing a
remote's base URL invalidates existing approvals; rotating its token does not.

Remote GitHub search uses instance credentials and requires administrator access.
Ordinary accounts retain local repository, issue and code search. Both search
routes check authorization before reading cached remote results.

## Outbound destinations

Webhook delivery and remote search connect to the IP address checked by the
private-address guard. The guard normalizes hexadecimal IPv4-mapped IPv6 and
checks the complete IPv6 link-local range. `BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1`
explicitly permits private targets for all these outbound operations, including
mirrors; leave it unset for an internet-facing instance.

Pinned HTTP responses are limited to 1 MiB, counted while reading the response
stream even when Content-Length is absent. A larger response closes the connection
and fails with `response exceeds 1048576 bytes`. Webhook deliveries record that
failure and follow their normal retry policy; remote search returns the error
without including partial results. Internal callers can set a smaller or larger
byte limit through `maxResponseBytes`.
The request timeout and cancellation signal cover TCP connection establishment,
the TLS handshake and response reads. TLS connections verify the original
hostname or numeric IP; numeric addresses are not sent as SNI hostnames.

Every mirror synchronization, hydration and default-branch lookup resolves and
validates its destination, then supplies that IP to Git through
`http.curloptResolve`. TLS certificates and HTTP Host headers still use the
original hostname. HTTP redirects are refused; configure the upstream's final
clone URL. Git's dumb HTTP alternate stores are also disabled by
`http.followRedirects=false`. These options are supported by Git 2.38, the minimum
version accepted by the server.

Mirror sync, hydration, reconfiguration and removal share a per-repository
SQLite advisory lock in the data directory. CLI and server processes use the
same lock, which is released if its process exits. Each operation reads the
current mirror configuration after acquiring the lock. Hydration fetches use
that checked URL directly. Synchronization replaces the configured `upstream`
URL under the same lock before fetching; its previous value cannot change the
target.
Changing the upstream URL or branch clears its freshness and hydration markers.

Switching a partial mirror to `full` keeps hydration pending until its reachable
objects have been verified. The next sync refetches omitted objects with filtering
disabled; an immediate clone or browse request performs the same checked
hydration before serving. A failed fetch leaves hydration pending for a retry.
Full mirrors from earlier versions are verified once before their first read.

Removing a partial mirror downloads its missing objects before unlinking it.
The removal verifies that every object reachable from the repository's refs is
present, then removes the Git upstream and the credential approval. Clone and
browse continue to work after removal. If hydration or verification fails, the
mirror row and its credential approval remain available for a retry.

Ordinary server Git commands permit local file transport only. Explicit mirror
network operations and runner checkouts opt into HTTP(S). This prevents a read,
diff or merge from triggering an unchecked promisor fetch, including on older Git
versions that lack `GIT_NO_LAZY_FETCH`. Browsing a partial mirror hydrates it through
the checked fetch path before reading its blobs.

## Reserved refs

Client pushes may update branches under `refs/heads/` and tags under `refs/tags/`.
Other namespaces, including `refs/replace/`, `refs/pull/` and `refs/buhtig/`, belong
to the server. Pre-receive rejects client updates and deletions in those namespaces.

Every server Git child receives `GIT_NO_REPLACE_OBJECTS=1` after caller-supplied
environment values. Existing replacement refs therefore cannot change the contents
shown for a commit or used by merge and branch-protection checks. Ordinary clones,
branch pushes, tags and server-created pull-request refs remain supported.
