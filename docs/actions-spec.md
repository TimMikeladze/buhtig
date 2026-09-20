# buhtig actions — spec (v0.6)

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
- `needs: [nope]` → `Job 'b' depends on unknown job 'nope'.`
- a `needs` cycle → `Job 'b' depends on job 'c' which creates a cycle in the dependency graph.`
- `github.event_name == 'push' && startsWith(github.ref, 'refs/heads/')` → `true`

One thing the packages do **not** give us: `convertWorkflowTemplate` is built to serve an editor,
so the template it returns keeps what a language server needs and drops what only a runner needs —
a step's `with`, `shell`, `working-directory` and `timeout-minutes`, and a job's `defaults` and
`timeout-minutes`, are all validated and then thrown away. So validation and `on:` come from the
template, and the execution model is read from the raw token tree the parser produced
(`src/actions/model.ts`). Tokens, not re-parsed YAML: expressions stay expressions.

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

## Engine (implemented in v0.6, `src/actions/`)

### `workflows.ts` — discovery, parse, validate

`loadWorkflowsFromDir(root)` and `loadWorkflowsFromCommit(gitDir, sha)` find
`.github/workflows/*.{yml,yaml}` — the second reads blobs through
`git ls-tree`/`cat-file`, so a run never needs a checkout to know what it should
do. Each file comes back as a `LoadedWorkflow` with a `template` (validated
shape and `on:`), a `model` (what the planner and executor read) or
diagnostics (`{ message, line, col }`). A broken workflow fails that workflow
only; the rest of the repo still runs.

### `model.ts` — the execution model

Job and step fields read straight off the parse tree, including the ones the
template drops. Cheap, and it is the layer to extend when the schema gains
something new.

### `events.ts` — trigger matching

`matchesTrigger(template, event)` for `push` (branches / branches-ignore / tags /
tags-ignore / paths / paths-ignore, with GitHub's glob dialect: `*`, `**`, `?`,
`+`, `!`), `pull_request` (same filters plus `types`), `workflow_dispatch`
(inputs) and `schedule` (cron, parsed by the parser). Negative patterns and the
"ignore wins" precedence follow GitHub: you may not use both `branches` and
`branches-ignore` in one event — the schema already rejects that.

### `expr.ts` — expressions

Converts `github`, `env`, `vars`, `secrets`, `matrix`, `needs`, `steps`, `job`,
`runner`, `strategy` and `inputs` to `@actions/expressions` data, evaluates an
expression or a whole token tree, and supplies the functions the library leaves
to the runtime: `success()`, `failure()`, `always()`, `cancelled()` against the
current status, and `hashFiles()` over the workspace. An unknown context is an
error at parse time, as on GitHub, rather than a silent empty value.

### `plan.ts` — matrix and DAG

`planWorkflow(model, ctx)` expands `strategy.matrix` (cross product, then
`exclude`, then `include`'s extend-or-append rule), honours `max-parallel` and
`fail-fast`, names legs `test (20, ubuntu-latest)` the way GitHub does, flattens
`runs-on` to labels and returns the jobs in `needs` order. Output is a flat list
of `PlannedJob`s a queue can store as they are.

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
- The `GITHUB_*` and `RUNNER_*` environment the toolkit reads, including
  `GITHUB_EVENT_PATH` and `RUNNER_TOOL_CACHE`. Without those, real actions fail
  before they do anything.
- `defaults: { run: { shell, working-directory } }` on the job, applied to steps
  that are silent about them.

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

## Distributed layer (built in v0.7)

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

**v0.7 built everything in the plan below.** The queue and its tables, the runner
protocol and `buhtig runner`, secrets and variables, the container backend with
`services:` and docker actions, artifacts and caches, and the GitHub-shaped API
with the Actions UI on top. `docs/actions-runtime-spec.md` records the decisions
taken while building it; what follows is the v0.6 engine and the plan that led
here, kept because the reasoning still explains the shape.

Built and tested in v0.6: `workflows.ts`, `model.ts`, `events.ts`, `expr.ts`,
`plan.ts`, `exec.ts`, `actions.ts`, and `buhtig actions {list,validate,run}` — a
local `act`-style runner that executes a workflow from a working tree on the
host backend. Verified end to end: a matrix with `include`, job `outputs` read
through `needs`, a local composite action with inputs and outputs, secret
masking, and `actions/setup-node@v4` fetched from github.com, installing Node 22
and putting it on `PATH` for the next step.

## Plan — what is left, in order

Each step is shippable on its own and leaves the product working. The order is
dependency order, not preference: nothing below can be built before the thing
above it.

### 1. Tables and the run record

The six tables above, plus `recordRun()` on the push and pull-request paths:
match triggers, plan the jobs, write `workflow_runs` and `workflow_jobs` as
`queued`. Nothing executes yet, which is the point — the queue is observable
before anything can drain it, so a bad plan is visible rather than half-run.

### 2. Runner protocol and the `buhtig runner` daemon

The six routes above, then `buhtig runner --url … --token … --labels …` running
the executor that already exists. Leases first, not last: a job whose lease
expires goes back to `queued`, so a runner killed mid-step costs one job and no
operator action. This is the step that makes it scalable — the server holds all
state, runners hold none, and adding capacity is running the binary again.

### 3. Secrets and variables

`actions_secrets` / `actions_variables` at repo and org scope, sealed with
XChaCha20-Poly1305 under `BUHTIG_SECRET_KEY`, decrypted only to hand to a job
the server itself scheduled, and registered with the masker before the job's
first step. A fork pull request gets no secrets and a read-only token.

### 4. Container backend

**The host backend has no boundary.** Steps run as processes on the runner's
machine, which is correct for a single-tenant box and wrong for anything where
someone who can push a branch is not someone you would give a shell to. Until
this lands, a buhtig instance taking untrusted workflows is a remote code
execution hole, and the runner says so at startup unless `--unsafe-host` is
passed.

One container per job, image from `runs-on` (mapped by the runner's label
config) or `container:`, no docker socket mounted, dropped capabilities,
read-only root with a writable workspace. `services:` comes with it, since it is
the same plumbing. Docker actions (`runs.using: docker`) become possible here
and not before.

### 5. Artifacts and caches

`upload-artifact` / `download-artifact` and `actions/cache` speak a fixed HTTP
protocol; implementing it under `/api/v1/repos/:o/:r/actions/` is what makes the
common workflows actually portable rather than nearly portable. Blobs go beside
the repos in the data dir, with a retention sweep.

### 6. GitHub-shaped API and the Actions UI

The `/actions/*` routes above, then the screens: a run list on the repo, a run
page with the job graph, a job page streaming logs, and re-run / cancel. The API
comes first so the UI has nothing private to reach for.

## Reusable workflows, concurrency and dispatch (v0.7)

All three shipped after the six steps above; `docs/actions-runtime-spec.md` §7
records how. The short version: a `uses:` job is expanded on the server when the
run is recorded, so runners stay ignorant of calls; `concurrency:` is enforced
at acquire time, with a cancel reaching a running job as a message on its next
heartbeat; and `workflow_dispatch` validates its inputs against the workflow as
it exists at the ref being dispatched.

## Deliberately not shipping

- **`pull_request_target`.** It runs the base branch's workflow, with secrets
  and a write token, against a fork's code. It is the single worst footgun in
  the product and most real-world Actions compromises route through it. A
  workflow that uses it gets a clear parse-time error, not a silent skip.
- **A marketplace.** `uses:` fetches from a configured registry (github.com by
  default) with an optional allowlist. There is no curation story and there
  should not be one.
- **Hosted runners.** There is no pool to rent. `runs-on: ubuntu-latest` means
  whatever the operator's runner labels say it means, and the runner config maps
  it to an image.
