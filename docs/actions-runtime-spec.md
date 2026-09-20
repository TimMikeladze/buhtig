# buhtig actions — the distributed runtime (v0.7)

v0.6 built the engine: parse, plan, execute a job on this machine. This is the
other half — the queue, the runners, the secrets, the boundary, the storage and
the API. `docs/actions-spec.md` holds the design rationale and the threat model;
this file is the build plan and the decisions taken while building it.

Six steps, dependency-ordered, each shippable alone. **All six are built**; what
follows is what was built and why, including the decisions that only came up
once the code existed.

## 1. Tables and the run record

Migration `012_actions`:

```
workflow_runs    id, repo_id, workflow_path, workflow_name, workflow_content, name, event,
                 action, ref, head_branch, sha, actor_id, run_number, run_attempt,
                 status, conclusion, event_payload, secrets_allowed, created_at, started_at, completed_at
workflow_jobs    id, run_id, job_key, leg_id, name, matrix_json, needs_json, labels_json,
                 if_expr, status, conclusion, runner_id, runner_name, token_hash,
                 lease_expires_at, attempts, started_at, completed_at, steps_json, outputs_json, error
workflow_logs    job_id, seq, stream, line, at          -- PK (job_id, seq), capped per job
runners          id, scope_type, scope_id, name, labels_json, token_hash, ephemeral,
                 status, last_seen_at, created_at
runner_tokens    token_hash, scope_type, scope_id, expires_at, used_at   -- one-shot registration
actions_secrets  scope_type, scope_id, name, ciphertext, nonce, created_at, updated_at
actions_variables scope_type, scope_id, name, value, created_at, updated_at
```

`recordRun()` hangs off the existing event bus (`push`, `pull_request`), the
same place the webhook dispatcher listens. It loads the workflows **from the
commit** (`loadWorkflowsFromCommit`, no checkout), matches triggers, plans the
matrix and `needs` DAG, and writes one `workflow_runs` row plus one
`workflow_jobs` row per leg, all `queued`. Nothing drains the queue yet — that
is the point of shipping it alone.

Decisions:

- **The run stores the workflow source.** A run is then immutable and a runner
  never needs repo access to know what to execute: the acquire payload carries
  the YAML, the runner re-parses and re-plans it, and picks its leg by
  `job_key` + matrix. That avoids serializing `TemplateToken` trees, which do
  not round-trip through JSON.
- **`run_number` is per repo per workflow path**, as on GitHub.
- **`secrets_allowed`** is decided at record time (a fork PR gets 0), so step 3
  has nothing to re-derive.
- A workflow with diagnostics is skipped for that workflow only; the others in
  the repo still run.

## 2. Runner protocol and `buhtig runner`

Plain JSON on the same port, `Authorization: Bearer <runner token>`:

| Route | Purpose |
| --- | --- |
| `POST /api/v1/runners/register` | one-shot registration token → runner id + token |
| `POST /api/v1/runners/jobs/acquire` | long-poll (25 s), label match, returns a job + lease |
| `POST /api/v1/runners/jobs/:id/lease` | heartbeat, extends the lease; `{cancelled:true}` tells the runner to stop |
| `POST /api/v1/runners/jobs/:id/logs` | batched log lines |
| `POST /api/v1/runners/jobs/:id/steps` | step results so far |
| `POST /api/v1/runners/jobs/:id/complete` | conclusion + outputs |

**Leases first.** A job carries `lease_expires_at`; a sweeper on the server
moves any `in_progress` job whose lease has passed back to `queued` and bumps
`attempts`. A runner that dies costs one job and no operator action. The server
holds every piece of state; the runner holds none, so capacity is `buhtig
runner` run again.

Dispatch eligibility, evaluated at acquire time (not at plan time):

- every job in `needs` is `completed`, and
- its `if:` — evaluated with the real `needs` context — is true.

A job whose needs failed is marked `skipped` rather than dispatched; a job whose
`if:` is false likewise. Both are resolved inside the same transaction that
hands out a lease, so two runners cannot take the same job.

## 3. Secrets and variables

`XChaCha20-Poly1305`, implemented in `src/services/crypto.ts` (Bun's
`node:crypto` carries no ChaCha cipher, and WebCrypto has none either, so this
is ChaCha20 + Poly1305 + HChaCha20 in TypeScript, checked against the RFC 8439
and draft-irtf-cfrg-xchacha vectors in the tests).

Key: `BUHTIG_SECRET_KEY` (hex, base64 or passphrase — HKDF-SHA256 to 32 bytes).
Without it, a random key is generated once and kept in `settings`, with a
warning at startup: that protects a leaked database file no better than the file
itself, which is why the warning exists.

Scope is `repo` or `org`; a repo secret shadows the org secret of the same name.
Values are decrypted only when a job is handed out, and every value is fed to
the masker **before the first step runs**, so a secret echoed by a step is
`***` in storage, not just in the UI. A fork pull request (`secrets_allowed=0`)
gets `{}` and a read-only job token.

## 4. Container backend

**Until this step, a buhtig instance that accepts untrusted workflows is a
remote code execution hole.** The host backend runs steps as processes on the
runner's machine with no boundary. `buhtig runner` therefore refuses to start on
the host backend unless `--unsafe-host` is passed.

`src/actions/backend.ts` introduces the seam the executor spawns through:

```ts
interface Backend {
  spawn(command: string[], opts): Subprocess     // where a step's process runs
  pathFor(hostPath: string): string              // host path → path inside the job
  start(), stop()
}
```

The host backend is the identity mapping over `Bun.spawn`. The docker backend
starts one container per job — image from `container:` or from the runner's
label map (`--image ubuntu-latest=catthehacker/ubuntu:act-22.04`), no docker
socket mounted, `--cap-drop ALL --cap-add DAC_OVERRIDE`,
`--security-opt no-new-privileges`, a
read-only root with tmpfs for `/tmp` and `/home`, and three bind mounts:

| host | container |
| --- | --- |
| workspace | `/github/workspace` |
| job temp | `/github/temp` |
| actions cache | `/github/actions` (read-only) |

`services:` come with it: one container each on a per-job network, reachable by
their service id, with `job.services.<id>.{id,ports,network}` filled in. Docker
actions (`runs.using: docker`, `uses: docker://image`) become possible here and
nowhere else.

A read-only root breaks actions that install into `/usr/local`
(`setup-node` does), so `--writable-root` opts out of that one control.

## 5. Artifacts and caches

Both speak fixed protocols the official actions hard-code. Implemented under
the runtime base URL handed to the job, authenticated by the job token:

- **Artifacts v4** — twirp `ArtifactService/{CreateArtifact,FinalizeArtifact,
  ListArtifacts,GetSignedArtifactURL}` plus the signed `PUT` the runner uploads
  the zip to.
- **Cache v2** — twirp `CacheService/{CreateCacheEntry,FinalizeCacheEntry,
  GetCacheEntryDownloadURL}`, and **cache v1** (`_apis/artifactcache/…`) for
  `actions/cache@v3`, since both are still in the wild.

Blobs live under `<data>/actions-blobs/<repo id>/…`. Caches are scoped by repo
and by ref (a branch reads its own entries and the default branch's, as on
GitHub); artifacts are listed, downloaded and deleted through the GitHub-shaped
REST routes. A sweep drops artifacts past their retention and caches past 7 days
idle.

## 6. GitHub-shaped API, then the UI

`/api/v1/repos/:o/:r/actions/` — `workflows`, `runs`, `runs/:id`,
`runs/:id/jobs`, `runs/:id/rerun`, `runs/:id/cancel`, `jobs/:id`,
`jobs/:id/logs`, `artifacts`, `secrets`, `variables`, `runners`,
`runners/registration-token` — in GitHub's shapes, so `gh run list`-style
tooling ports over.

The API lands first so the UI reaches for nothing private: an Actions tab on the
repo with the run list, a run page with its jobs, and a job page that polls the
log. Re-run and cancel are buttons on those pages.

## Deliberately still not shipping

`pull_request_target`, a marketplace, hosted runners (all three in
`docs/actions-spec.md`), and `concurrency:` groups — the last because a correct
implementation needs cancel-in-progress semantics across runs, and a wrong one
silently drops work.

## What changed while building it

- **A runner re-plans rather than replaying a plan.** The acquire payload carries
  the workflow source and the leg's `job_key` and matrix; the runner parses and
  plans it again and picks its leg. Serializing the parser's token tree through
  JSON does not round-trip, and re-parsing is deterministic.
- **The runner clones the workspace itself** before the first step, with the job
  token as the git credential. GitHub leaves the workspace empty and makes you
  use `actions/checkout`; here both work, because that token is also a read-only
  git credential for that one repo, which is what makes `actions/checkout`
  against this server work at all.
- **A workflow that does not parse is recorded as a failed run.** It cannot say
  what triggers it, so it is recorded against whatever event arrived — which is
  how GitHub surfaces an invalid workflow file, and better than a silent skip.
- **The default shell is a property of the backend, not the machine.** Looking
  for `bash` on the dispatching host is wrong the moment the step runs in a
  container.
- **`--read-only` needs an escape hatch.** Actions that install into `/usr/local`
  (`setup-node` does) cannot run on a read-only root, so `--writable-root` opts
  out of that one control while keeping the rest.
- **`--cap-drop ALL` alone breaks every job on Linux.** The bind mounts are owned
  by the user running the runner; a container root without `CAP_DAC_OVERRIDE`
  cannot read the step script or write `$GITHUB_OUTPUT`. macOS hides this,
  because Docker Desktop's file sharing remaps ownership — CI on Linux did not.
  That one capability is added back; it reaches nothing outside the job's own
  filesystem.
- **Blob URLs are signed, not stored.** The HMAC covers direction, kind and id,
  so a leaked URL cannot be edited into one for another blob and nothing extra
  has to be persisted to check it.

## 7. The three that were left open

Shipped after the six, in one pass, because each turned out to need the same
seam: expansion at record time.

### Reusable workflows (`jobs.<id>.uses`)

`src/actions/reusable.ts` expands a call **on the server, once, when the run is
recorded**. The called workflow is resolved (a local path out of the run's own
commit; `owner/repo/path@ref` through the same SHA-keyed cache actions use),
parsed, planned, and its jobs become rows of the calling run.

Decisions:

- **Expansion, not delegation.** A runner never resolves a call: each row
  carries the source it runs (`workflow_jobs.workflow_content`) and the job and
  leg as *that* file names them (`exec_job_key`, `exec_leg_id`). The runner's
  code did not change — it was already "parse the workflow you were handed and
  run this leg".
- **Two keys per row.** A row keeps its own `job_key` (`build / compile`) and
  the calling job's `parent_key` (`build`). `needs` are matched against either,
  so a call's internal `needs` work *and* `needs: [build]` on the caller waits
  for the whole group.
- **A group's outputs are the ones it declared.** When the last row of a group
  finishes, `on.workflow_call.outputs` is evaluated against that group's job
  outputs and written back, so `needs.build.outputs.artifact` is what the called
  workflow promised rather than a merge of its internals.
- **Secrets are passed by name, never by value.** `secrets: NAME: ${{
  secrets.OTHER }}` is read *without* evaluating it, and the row stores
  `{NAME: OTHER}`. Anything more complex than a plain `${{ secrets.X }}` is a
  plan-time error, because the alternative is a secret value in a queue row.
  `inherit` composes with what the caller itself was given, so a chain of calls
  narrows and never widens.
- Nesting is flattened breadth-first with GitHub's four-level limit; the fifth
  is an error rather than a silent stop.

### `concurrency:` groups

Workflow level on `workflow_runs`, job level on `workflow_jobs`, both with
`cancel-in-progress`. The rule is GitHub's: one runs, one waits, a third
replaces the waiter.

- The *waiting* run stays `queued` — `acquireJob` skips any job whose run has an
  older, unfinished run in its group. There is no separate "pending" state to
  get out of step with reality.
- Cancelling something already running is a **message**: the lease is zeroed,
  the runner hears `cancelled: true` on its next heartbeat and reports back.
  That is why a cancelled run stays `in_progress` for a moment — the queue never
  pretends a step stopped before it did.
- This is the part the v0.6 spec said it would not ship without cancel-in-progress
  semantics, and that is exactly what took the work.

### `workflow_dispatch` from the UI

`POST /actions/workflows/:workflow/dispatches` resolves the ref to a commit,
reads the workflow **at that commit**, validates the inputs against what it
declares (required, defaults, `number`/`boolean` coercion, `choice` options) and
records the run. The Actions tab builds the form from the same declaration the
server validates against, so the form is a convenience and not the check.

One asymmetry worth recording: `convertWorkflowTemplate` keeps a
`workflow_dispatch` input's `default` but drops a `workflow_call` input's, so
both are read off the raw token tree in `model.ts` — the same reason the
execution model lives there.
