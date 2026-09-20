# buhtig actions — spec (v0.5)

CI in the same binary, speaking GitHub Actions' workflow syntax. The goal is
*swap-in*: a repo's existing `.github/workflows/*.yml` runs unchanged, the same
expressions mean the same things, and the run/job/log API is shaped like
GitHub's so existing tooling keeps working.

Non-goal: the GitHub Actions *service*. No hosted runner fleet, no billing, no
`workflow_run` from other repos' installations, no reusable-workflow marketplace
semantics beyond `uses:`.

## Why this is tractable

GitHub open-sourced the two pieces that are genuinely hard to reimplement, both
MIT, both plain TypeScript with no native deps:

| Package | Version | What it gives us |
| --- | --- | --- |
| [`@actions/workflow-parser`](https://www.npmjs.com/package/@actions/workflow-parser) | 0.3.61 | The real workflow schema (`workflows-v1.0.json`), YAML → typed `WorkflowTemplate`, and validation errors with file/line/col. This is the parser behind GitHub's own workflow language server. |
| [`@actions/expressions`](https://www.npmjs.com/package/@actions/expressions) | 0.3.61 | Lexer, parser and evaluator for `${{ }}`, with the well-known functions (`contains`, `startsWith`, `format`, `toJSON`, `fromJSON`, `hashFiles` hook, status functions). |

Deps are only `yaml` and `cronstrue`. Both packages are released from
[`actions/languageservices`](https://github.com/actions/languageservices) and
track the product, so schema drift is an upgrade, not a rewrite.

What that buys us, verified by spike:

- `bogus: 1` under a job → `ci.yml (Line: 6, Col: 5): Unexpected value 'bogus'`
- `run:` and `uses:` on the same step → `Unexpected value 'uses'`
- a job without `runs-on` → `Required property is missing: runs-on`
- `github.event_name == 'push' && startsWith(github.ref, 'refs/heads/')` → `true`

So **validity** is solved by using GitHub's own schema rather than SchemaStore's
approximation (`action-validator`, `actionlint`-as-wasm) or a hand-rolled zod
schema. We keep `actionlint` in mind only as an optional *lint* pass (shellcheck
of `run:` blocks, deprecated-action warnings) — it is a different job from
parsing.

Rejected alternatives:

- **`nektos/act` / `gitea/act` as the engine.** Proven (Gitea Actions and
  Forgejo both run a soft fork of act as a Go library, driven over gRPC with
  `actions-proto-go`), but it is Go, container-first, and would mean shipping a
  second binary and a second language toolchain next to a Bun single-binary
  product. We take the *architecture* from Gitea — server keeps the queue,
  stateless runners poll it — and not the code.
- **`github-actions-parser`** (cschleiden): the predecessor of the official
  packages, unmaintained since the language services shipped.
- **Hand-rolled zod schema over `yaml`**: cheap to start, guaranteed to diverge.

## Shape

```
push / PR / dispatch / cron
        │
        ▼
  trigger match ──► parse+validate ──► plan (matrix × needs DAG)
        │                                     │
        ▼                                     ▼
   workflow_runs                          jobs (queued)
                                              │  long-poll, labels
                                              ▼
                                    runner (buhtig runner)
                                              │  steps: run / uses
                                              ▼
                                    logs, outputs, conclusions
```

Server owns state, runners own execution and hold none. That is the scaling
story: add runners, the queue drains faster; a runner dying loses one job,
which is re-queued after its lease expires.

## Engine (implemented in v0.5, `src/actions/`)

### `workflows.ts` — discovery, parse, validate

`loadWorkflows(dir, commit)` reads `.github/workflows/*.{yml,yaml}` at a commit
through `git ls-tree`/`cat-file` (never a checkout), then `parseWorkflow` +
`convertWorkflowTemplate`. Returns one `LoadedWorkflow` per file with either a
template or diagnostics (`{ message, line, col }`). A broken workflow fails that
workflow only; the rest of the repo still runs.

### `events.ts` — trigger matching

`matchesTrigger(template, event)` for `push` (branches / branches-ignore / tags /
tags-ignore / paths / paths-ignore, with GitHub's glob dialect: `*`, `**`, `?`,
`+`, `!`), `pull_request` (same filters plus `types`), `workflow_dispatch`
(inputs) and `schedule` (cron, parsed by the parser). Negative patterns and the
"ignore wins" precedence follow GitHub: you may not use both `branches` and
`branches-ignore` in one event — the schema already rejects that.

### `contexts.ts` — expressions

Builds `github`, `env`, `vars`, `secrets`, `matrix`, `needs`, `steps`, `job`,
`runner`, `inputs` as `@actions/expressions` data, evaluates a single `${{ }}`
expression or an interpolated string, and resolves the status functions
(`success()`, `failure()`, `always()`, `cancelled()`) against the current job
state. Secrets are never printed: every secret value is registered with the
masker before a job starts, and `toJSON(secrets)` is blocked.

### `plan.ts` — matrix and DAG

`planWorkflow(template, ctx)` expands `strategy.matrix` (cross product, then
`include` merge/append rules, then `exclude`), honours `max-parallel` and
`fail-fast`, names jobs `test (20, ubuntu-latest)` the way GitHub does, resolves
`needs` into a DAG, and rejects cycles and unknown `needs` with a clear error
(the schema does not check those). Output is a flat list of `PlannedJob`s with
`needs`, `if`, `runsOn`, `labels`, `env`, `steps`.

### `exec.ts` — step execution

Runs one planned job:

- `run:` steps with `shell` (`bash`, `sh`, `pwsh`, `python`, `node`, `cmd`,
  custom `{0}` templates), `working-directory`, per-step `env`, `timeout-minutes`,
  `continue-on-error`.
- `uses:` steps: **JavaScript actions** (`runs.using: node20|node24`, with `pre`,
  `main`, `post`), **composite actions** (nested steps, own outputs), and local
  actions (`./path`). Docker actions (`runs.using: docker`) are deferred to the
  container backend.
- The runtime files GitHub gives a step — `$GITHUB_ENV`, `$GITHUB_OUTPUT`,
  `$GITHUB_PATH`, `$GITHUB_STATE`, `$GITHUB_STEP_SUMMARY` — plus the workflow
  command protocol on stdout: `::group::`, `::endgroup::`, `::error::`,
  `::warning::`, `::notice::`, `::debug::`, `::add-mask::`, `::add-matcher::`
  (parsed, ignored), and the deprecated `::set-output::`/`::save-state::`
  (honoured with a warning, as GitHub still does).
- Masking is applied to every log line before it leaves the executor, so a
  secret echoed by a step is `***` in storage, not just in the UI.

Action resolution: `owner/repo@ref` is fetched with `git clone --depth 1` from
`BUHTIG_ACTIONS_REGISTRY` (default `https://github.com`), cached under
`<data>/actions-cache/<owner>/<repo>/<ref>`, pinned by resolved SHA. No token,
no identifying headers. `uses: ./x` resolves inside the checkout.

## Safety

The threat model is *a workflow is untrusted code written by anyone who can push
a branch*.

| Risk | Answer |
| --- | --- |
| Step code escaping to the host | Execution backends, chosen per runner: `docker` (default, one container per job, no socket mount, dropped caps, read-only root + writable workspace), `host` (no boundary, opt-in with `--unsafe-host`, intended for a single-tenant box), `firecracker`/`krun` (one microVM per job — the Actuated model, deferred). |
| Secret exfiltration from a fork PR | `pull_request` from a fork gets no secrets and a read-only token, exactly like GitHub. `pull_request_target` is **not implemented** — it is the single biggest footgun in the product and we would rather not ship it. |
| Secret leaking into logs | Registered with the masker up front; masking happens in the executor before the line is written. `::add-mask::` extends it at runtime. |
| Malicious action tarball | Actions run under the same backend as the job (not on the host that fetched them); cache is keyed on the resolved SHA so `@v4` cannot be re-pointed mid-run; an allowlist (`BUHTIG_ACTIONS_ALLOW=owner/*`) restricts what `uses:` may reach. |
| Expression injection (`${{ github.event.issue.title }}` in a `run:`) | Untrusted context values are interpolated into the script through an environment variable rather than textual substitution when `BUHTIG_ACTIONS_SAFE_INTERP=1`; a lint warning otherwise, matching actionlint's check. |
| Runner token theft | Runner registration tokens are one-shot and exchange for a per-runner token; job tokens are scoped to the one repo and expire with the job. |
| Resource exhaustion | `timeout-minutes` (default 360) enforced by the executor, job log capped, concurrency groups honoured, per-runner job limit. |

## Distributed layer (v0.6 — designed, not yet built)

### Tables

```sql
workflow_runs(id, repo_id, workflow_path, name, event, ref, sha, actor_id,
              run_number, run_attempt, status, conclusion, created_at, started_at, completed_at)
workflow_jobs(id, run_id, name, job_key, matrix_json, needs_json, labels_json,
              status, conclusion, runner_id, lease_expires_at, started_at, completed_at, steps_json)
workflow_logs(job_id, seq, stream, line, at)          -- append-only, capped
runners(id, scope_type, scope_id, name, labels_json, token_hash, last_seen_at, status)
actions_secrets(scope_type, scope_id, name, ciphertext, nonce)
actions_variables(scope_type, scope_id, name, value)
```

Secrets are sealed with XChaCha20-Poly1305 under a key derived from
`BUHTIG_SECRET_KEY`; the server can decrypt only to hand them to a job it
scheduled.

### Runner protocol

Plain JSON over the same HTTP port (no gRPC, no second listener):

| Route | Purpose |
| --- | --- |
| `POST /api/v1/runners/register` | one-shot registration token → runner token |
| `POST /api/v1/runners/jobs/acquire` | long-poll (25 s), label match, returns a job + lease |
| `POST /api/v1/runners/jobs/:id/lease` | heartbeat, extends the lease |
| `POST /api/v1/runners/jobs/:id/logs` | batched log lines |
| `POST /api/v1/runners/jobs/:id/steps/:n` | step conclusion and outputs |
| `POST /api/v1/runners/jobs/:id/complete` | job conclusion, outputs |

Leases make it safe: a lease that expires re-queues the job, so a runner that
dies costs one job and no operator action. Scaling out is running the same
binary as `buhtig runner --url … --token … --labels self-hosted,linux,x64`.

### Compatible API surface

`/api/v1/repos/:o/:r/actions/{workflows,runs,runs/:id/jobs,jobs/:id/logs,
artifacts,secrets,variables,runners}` mirroring GitHub's shapes, so `gh run
list`-style tooling and dashboards port over.

## Status

Built and tested in v0.5: `workflows.ts`, `events.ts`, `contexts.ts`, `plan.ts`,
`exec.ts`, and `buhtig actions run` — a local `act`-style runner that executes a
workflow from a working tree on the host backend. This proves syntax
compatibility end to end without the server needing to exist.

Not built yet: the tables, the queue, the runner protocol, the container
backend, artifacts and caches, the Actions UI, and the GitHub-shaped API. They
are specified above and are the v0.6 slice.
