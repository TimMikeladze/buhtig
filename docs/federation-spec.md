# buhtig v0.4 — mirrors, pull-through proxy and federation

What this adds: any buhtig instance can **replicate a repo from anywhere** (GitHub, another
buhtig, any git HTTP host), serve it locally at local-disk speed, and **advertise itself** so
other instances can do the same to it. Three pieces, one mechanism.

## The mechanism

A mirror is a normal buhtig repo (row in `repos`, bare dir on disk) plus a row in `mirrors`
naming an upstream URL and a mode. Everything already built — browse, issues, PRs, permissions,
webhooks, the UI — keeps working on it, because nothing about the repo changes except that
buhtig, not a pusher, writes its refs.

### Modes

| Mode | Fetch | For |
| --- | --- | --- |
| `full` | all blobs, all branches, tags | a real replica you could serve if the upstream vanished |
| `minimal` | `--filter=blob:none` (commits and trees only), optionally one branch | the cheap case: metadata, history, PR/issue work, a few seconds and a few MB for a huge repo |
| `proxy` | `minimal` plus **pull-through on read** | a fast cache in front of GitHub |

`minimal` configures the upstream as a git *promisor* remote, so a blob nobody has fetched yet
is lazily fetched from upstream when something actually asks for it. That is what makes a
"minimal replication" still a usable repo rather than a broken one.

### Pull-through (the proxy)

`proxy` mode keeps a freshness window (`ttl_s`, default 60s). On `GET /:o/:r.git/info/refs`
for **upload-pack** — the first request of every clone and fetch — buhtig syncs first if the
mirror is older than the window, then answers. So:

- a cold `git clone` of a proxied repo costs one upstream fetch, then serves from local disk
- every clone after it, inside the window, costs **zero** upstream requests
- concurrent readers coalesce onto one in-flight sync (an in-memory promise per repo)

A sync failure on a repo that already has refs is not fatal: buhtig logs it, records
`last_error` and serves what it has. Only a mirror that has never synced fails the request.

`full` and `minimal` do not pull through; they refresh on the scheduler (`interval_s`,
default 900s) and on demand.

### Read-only

A mirrored repo rejects `git-receive-pack` with 403, and so does merging a pull request in it
(the server writes a ref there too, and the next sync would throw it away): its refs belong to the upstream. Delete
the mirror (`DELETE /api/v1/repos/:o/:r/mirror`) and the repo becomes an ordinary writable
repo holding everything that was replicated — that is also the "adopt a GitHub repo" path.

### Credentials

A private upstream needs a token. Tokens live in the `remotes` table and are **never written
to git config or a URL on disk**; each fetch passes
`-c http.extraHeader=Authorization: Basic <base64>` to that one git process. The API never
returns a token, only `has_token`.

One fetch runs per repo at a time: the scheduler, a pull-through clone and a manual sync
coalesce onto the same promise. A fetch is killed after 120s.

Outbound URLs are re-checked on **every** sync, not only when the mirror is created, through the
same SSRF guard as webhooks (`checkOutboundUrl`): loopback,
private, link-local, CGNAT and unique-local targets are refused unless
`BUHTIG_ALLOW_PRIVATE_WEBHOOKS=1`.

## Data

```sql
CREATE TABLE remotes (          -- a named upstream host, optionally with a token
  id, name UNIQUE, kind IN ('github','buhtig','git'), base_url, token, created_at
);
CREATE TABLE mirrors (          -- one per mirrored repo
  repo_id PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
  remote_id REFERENCES remotes(id) ON DELETE SET NULL,
  url, mode IN ('full','minimal','proxy'), branch, interval_s, ttl_s,
  last_sync_at, last_error, created_at
);
```

## API

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/v1/remotes` | admin | named upstreams (`has_token`, never the token) |
| `POST /api/v1/remotes` | admin | `{name, kind, base_url?, token?}`; `base_url` defaults per kind |
| `PATCH/DELETE /api/v1/remotes/:name` | admin | rotate the token / remove |
| `POST /api/v1/user/repos`, `POST /api/v1/orgs/:org/repos` | repo creator | extra `mirror: {url \| remote+source, mode, branch, interval_s, ttl_s}` — creates the repo and mirrors it |
| `GET /api/v1/repos/:o/:r/mirror` | read | status: mode, url, last sync, last error |
| `PUT /api/v1/repos/:o/:r/mirror` | repo admin | attach or reconfigure |
| `DELETE /api/v1/repos/:o/:r/mirror` | repo admin | unlink; the repo becomes writable |
| `POST /api/v1/repos/:o/:r/mirror/sync` | repo write | sync now, answers with the result |

`url` may be a full `https://` URL, or `remote` + `source` (`{"remote":"github","source":"facebook/react"}`),
which is resolved against that remote's `base_url`.

## Federation

Federation here is **pull-based and boring**: an instance publishes enough for another instance
to mirror it, and mirroring is the mechanism above.

| Route | Auth | Answers |
| --- | --- | --- |
| `GET /.well-known/buhtig` | none | `{node, name, version, api, git, federation}` — node id is stable per data dir |
| `GET /api/v1/federation/repos` | none | public repos: `full_name`, description, default branch, clone URL, `updated_at` |

So `buhtig mirror add acme/hello --from https://peer.example/acme/hello.git --mode minimal`
on instance B replicates from instance A, and a token from A makes private repos work too.
Nothing on A has to know B exists.

## CLI

```
buhtig mirror add <owner>/<name> --from <url> [--mode full|minimal|proxy] [--token <t>] [--data <dir>]
buhtig mirror list [--data <dir>]
buhtig mirror sync [<owner>/<name>] [--data <dir>]      # all due mirrors when no target
buhtig mirror remove <owner>/<name> [--data <dir>]
```

`mirror add` creates the repo if it does not exist (owned by the named user or org) and does
the first sync in the foreground, so the command finishing means the repo is there.

## Deliberately out of scope

Push mirroring (buhtig to upstream), mirroring issues and PRs (only git data is replicated),
signed federation between instances, and a UI for any of it. The API and CLI are the surface
for v0.4; the repo page shows nothing about being a mirror yet.
