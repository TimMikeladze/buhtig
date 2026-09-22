# Security hardening — 2026-09-21

Follow-up to the security review. Four fixes; the "unsandboxed host runner" finding
turned out to be already guarded (`--backend host` refuses without `--unsafe-host`,
src/runner-cli.ts), so it needs no change.

## 1. `uses:` path validation (src/actions/actions.ts)

`parseUses` accepted unvalidated `owner/repo/subdir` segments, so `uses: ../../escape@v1`
could write outside the actions cache (`join(cacheDir, owner, repo, sha)`,
`join(root, subdir)`), and a ref starting with `-` could inject git options.
Fix: every path segment must match `[A-Za-z0-9._-]+`, not be `.`/`..`, not start
with `-`; the ref must match the same charset plus `/`, not start with `-` or `/`,
and contain no `..`. Bad input returns null (already the "not an action" path).

## 2. Remote tokens encrypted at rest (src/services/mirrors.ts)

Mirror/federation tokens sat plaintext in `remotes.token`, unlike actions secrets.
Fix: seal with the existing XChaCha20-Poly1305 helpers under `secretKey(db)`
(AAD binds the remote name), stored as `v1:<nonce-b64>:<box-b64>` in the same
column. Reads decrypt; a value without the `v1:` prefix is legacy plaintext and
passes through (upgraded on the next token update). The API already exposes only
`has_token`, so no API change.

## 3. Webhook DNS pinning + IPv6 translation ranges (src/services/webhook-url.ts, webhooks.ts)

Two gaps:

- TOCTOU / DNS rebinding: the URL was resolved for the check, then `fetch`
  resolved it again — a rebinding DNS server could pass the check and answer
  the delivery from a private IP. Fix: resolve once into a target
  (`resolveWebhookTarget` → url + ip + family), then deliver over a socket we
  open ourselves to that exact IP (`deliverPinned`: node:net connect, TLS via
  node:tls with `servername` = the original host so certificates still verify,
  request via node:http `createConnection`). Redirects are not followed (same
  as the old `redirect: "manual"`).
- `isPrivateAddress` missed 6to4 (`2002::/16`) and Teredo (`2001:0000::/32`).
  Fix: parse IPv6 into numeric groups; block Teredo outright, and for 6to4
  extract the embedded IPv4 address and check it with the existing v4 rules.

`checkWebhookUrl` keeps its signature (used by webhook create/update) and now
delegates to `resolveWebhookTarget`.

## 4. gh mode refuses non-loopback bind (src/gh/server.ts)

`buhtig gh` is an unauthenticated proxy to the caller's GitHub token. It now
refuses to bind anything but loopback unless `BUHTIG_UNSAFE_GH_REMOTE=1` is set,
with the reason in the error. Checked before the token is even used.

## Tests & docs

- parseUses: hostile `uses:`/ref cases in test/actions.test.ts.
- mirrors: stored token is ciphertext, sync still authenticates.
- webhook-url: 6to4/Teredo cases in test/webhook-url.test.ts; delivery tests
  (test/webhooks.test.ts) already exercise the pinned path end-to-end against
  127.0.0.1 receivers (they set BUHTIG_ALLOW_PRIVATE_WEBHOOKS).
- gh server: non-loopback start refused in src/gh/server.test.ts.
- README: update the Configuration table and the relevant sections.
