# Actions runner and storage boundaries

`buhtig runner` uses Docker by default. Host execution still requires `--backend host --unsafe-host` and grants workflows the runner user's access to the machine.

## Network and image policy

Job and sibling action containers use `--network none` and `--pull=never` by default. Pre-pull approved images on the runner. `BUHTIG_RUNNER_ALLOW_PULLS=1` permits automatic pulls from the built-in public registry list; custom registries also require `BUHTIG_RUNNER_UNSAFE_NETWORK=1`.

`BUHTIG_RUNNER_UNSAFE_NETWORK=1` enables the job bridge, services and service port publishing. This mode lets workflow code reach the runner host and private network. Network-dependent steps and artifact/cache clients require this mode, so use a dedicated runner whose workflows are trusted. The runner itself checks out the repository before container execution.

Dockerfile actions require `BUHTIG_RUNNER_ALLOW_BUILDS=1`. Their build executes in the Docker daemon outside the job container's resource limits. Enabled builds use `--network=none` unless the unsafe-network switch is set. Prefer prebuilt images for untrusted jobs.

## Execution and logs

A job has one deadline across checkout, preparation, action resolution/builds, steps and post steps. The default is 360 minutes; matrix expressions in `timeout-minutes` use the selected leg. Step timeouts cannot extend the job deadline. Cancellation kills owned process groups and stops the Docker backend. Docker cleanup has one additional shared ten-second allowance across repeated stop calls; a failed or unresponsive daemon can still prevent resource removal.

Output limits apply before workflow-command parsing, secret masking or upload: 8 KiB per complete line, 4 MiB of raw output, 10,000 lines and 4,096 workflow commands per job. Oversized lines emit no partial prefix, so splitting a secret cannot bypass masking. Output or mask-count exhaustion fails the job, including jobs using `continue-on-error` or post steps.

Runner log transport serializes uploads and drains before completion revokes the job credential. Its queued/in-flight JSON is bounded to 4 MiB and 4,000 lines; batches stay below 512 KiB and 500 lines. Requests time out after ten seconds. Network errors, 429 and 5xx responses receive up to three attempts; other errors fail immediately and abort execution.

## Runner credentials and public URLs

Every runner job request requires both the registered runner's bearer credential and `X-Buhtig-Job-Token` for the current attempt. Reports recheck that attempt after body parsing. Missing credentials, expired leases and reports from an earlier attempt are rejected even if the same runner acquired the retry. The cancelled holder can drain logs and report cancellation while artifact/cache/git credentials remain revoked. Upgrade server and runners together.

`BUHTIG_PUBLIC_URL` is a validated HTTP/HTTPS origin for remote clone, API, artifact/cache, planning and federation URLs. Paths, userinfo, queries and fragments are rejected. Request Host headers do not select these destinations; internal hooks continue using the listener's local address.

## Docker options

Workflow `container.options` and service `options` accept resource and health flags only. Quoted values are preserved, including health commands with spaces. Unsupported flags fail before Docker starts a container.

| Options | Accepted flags |
| --- | --- |
| CPU | `--cpus`, `--cpu-shares` |
| Memory | `--memory`, `--memory-reservation`, `--memory-swap`, `--shm-size` |
| Processes | `--pids-limit` with a positive integer |
| Health | `--health-cmd`, `--health-interval`, `--health-timeout`, `--health-start-period`, `--health-start-interval`, `--health-retries`, `--no-healthcheck` |

Jobs, services and Docker action containers default to ceilings of two CPUs, 2 GiB of memory and 256 processes. Workflow options can select positive limits at or below those ceilings. Memory reservation, shared memory and combined memory/swap limits cannot exceed the memory ceiling; unlimited and zero values are rejected. Swap defaults to the memory limit, which disables additional swap. Host mounts, devices, namespace selection, privileged execution, capability changes and security overrides are unavailable to workflows.

The runner operator can raise or lower ceilings through `BUHTIG_RUNNER_MAX_CPUS`, `BUHTIG_RUNNER_MAX_MEMORY_BYTES` and `BUHTIG_RUNNER_MAX_PIDS`. CPU accepts a positive finite number; memory bytes and processes require positive integers. Invalid configuration fails when constructing the Docker backend. Workflow `env` values do not change these settings. CPU shares remain bounded to Docker's maximum of 262144 and do not remove the CPU quota.

Job containers drop capabilities except `DAC_OVERRIDE`, set `no-new-privileges`, mount the workspace and job temporary directory, and mount the fetched action cache read-only. The container root is read-only unless the runner operator passes `--writable-root`.

Services drop capabilities except `DAC_OVERRIDE`, `CHOWN`, `SETUID` and `SETGID`, which let standard database images initialize their internal data and change user. Services set `no-new-privileges`; their writable filesystem and configured published ports remain available. Services do not receive host bind mounts or a Docker socket.

Job, service and Docker action image references are validated before Docker receives them. Registry ports, tags and digest references remain supported. Docker arguments end with `--` before the image, so workflow image names and action arguments cannot become daemon options.

Docker action builds retain the original workspace or cache root when resolving the action. Dockerfiles and context files are opened beneath that root without following links, including when an action directory is replaced after resolution. The Dockerfile is capped at 1 MiB and passed through stdin with `--file -`.

Build contexts are copied into a private temporary snapshot outside the job mounts. Docker receives only the snapshot path, so subsequent workspace changes cannot redirect its reads. Binary contents and executable file modes are preserved. Nested Dockerfiles and relative `COPY` remain supported. Contexts allow at most 10,000 entries, 64 MiB per file, 256 MiB total and 64 directory levels. Symlinks and nonregular files are rejected before Docker applies ignore rules; `.git` entries are omitted. The snapshot is removed after success or failure.

Linux enumerates opened directory descriptors. macOS validates directory identity before and after bounded enumeration; copied contents are independently opened without following links beneath the trusted root. Directory-race failures return a generic error without exposing enumerated names.

## Runner environment and runtime files

Docker steps receive the runner's standard job variables and explicitly supplied runtime, workflow, job and step environments. They do not inherit the runner process environment, including `BUHTIG_RUNNER_TOKEN` or unrelated host credentials. Docker steps use `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` unless the explicit environment supplies another `PATH`. Host execution retains its ambient environment and requires the existing `--unsafe-host` acknowledgement.

The runner reads output, environment, path, state and summary channels through descriptor-based confined reads. Files must be regular files inside the job's temporary directory; parent and final symlinks are rejected during opening. FIFO channels cannot block a reader. Each channel is capped at 1 MiB, including bytes appended while it is being read. Invalid channels fail the step before any channel values are applied.

## Container cleanup

`runJob` stops its backend on every exit, including failed preparation, step failures and cancellation. Docker preparation also rolls back services if a later service or the job container fails to start. Job, service and action containers carry a random job-owner label; cleanup includes siblings and containers whose startup failed before an ID was returned.

Docker actions are created before the attached client starts. Cleanup therefore cannot race a pending creation request and leave a new sibling behind. Cancellation and execution timeouts remove containers through Docker instead of only killing the Docker client. A Docker execution timeout stops the job's containers; subsequent steps cannot continue in that stopped runtime.

## Cache reservations

A cache reservation belongs to the repository, ref and job attempt that created it. Its owner is stored in `settings` under `actions_cache_owner:<cache id>`, together with the job token hash. A competing reservation receives HTTP 409. Both legacy REST uploads and the newer cache protocol enforce the same ownership checks. Completed caches are immutable.

A run can restore caches from its own ref and the repository's default branch. Restoring grants download permission only. Existing finalized caches remain readable after upgrade. A later job can reclaim an unfinished reservation after its owning attempt completes, loses its lease or changes token. Reclamation uses the upload lock and assigns a new random path and owner, so previous upload URLs remain invalid even if the old runner resumes. Legacy unfinished reservations without an identifiable owner cannot be reclaimed and expire through the storage sweeper.

## Signed URLs

Blob URLs expire after one hour and bind the operation, blob kind, ID, path and expiry. Upload signatures also bind the issuing job attempt, which must have a live lease. An upload URL cannot be used for GET, and a download URL cannot be used for PUT. Finalization prevents subsequent writes even when an upload URL has not expired. Downloads expose finalized blobs only.

Artifact names cannot replace another artifact in the same run. A new workflow run has its own artifact namespace.

## Upload limits

Binary uploads stream to temporary files, count the received bytes and rename completed files atomically. An interrupted or oversized upload leaves previously accepted data intact. Cache range retries preserve bytes outside that range.

The default maximum artifact/cache blob size is 10 GiB. `BUHTIG_MAX_BLOB_BYTES` can lower that limit to a positive integer number of bytes; values above 10 GiB do not raise it. The limit applies to whole bodies, total staged Azure blocks, assembled block lists including repeated blocks, and the final offset and declared total of ranged cache writes. Block lists are limited to 1 MiB and 50,000 entries. Oversized uploads return HTTP 413. Invalid range syntax or a body length different from its range returns HTTP 400.

Writes, finalization and deletion of the same blob are serialized. The repository quota defaults to 1 GiB and the instance quota to 5 GiB, configured through `BUHTIG_ACTIONS_REPO_QUOTA_BYTES` and `BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES`. A shared ledger reserves bytes before writes, including staged blocks, concurrent uploads and temporary range/assembly copies. Replacement can require space for the old and new file simultaneously. Exhausted quota returns HTTP 413 while preserving the previous accepted blob.

Artifact protocol deletion uses the shared service to remove both metadata and bytes. Reconciliation removes recognized orphan files after 24 hours, skips active uploads and never follows symlinks. Scheduled scans retain progress across bounded passes; manual sweeps finish the traversal. Shutdown drains the active sweep and closes its directory iterators before closing the database.

## Verification

`bun test test/actions-security.test.ts test/upload.test.ts test/actions-container.test.ts test/actions-runner-boundaries.test.ts test/actions-build-security.test.ts test/actions-storage.test.ts test/actions-runner.test.ts test/actions-reusable.test.ts`

The security regressions initially reported eight failures covering Docker options, cache scope and ownership, finalization, signature operations, upload size and lease expiry. A separate concurrent reservation regression initially returned HTTP 500 instead of HTTP 409. Two resource-ceiling regressions initially accepted unlimited resources and invalid operator configuration. The dead-reservation regression initially returned HTTP 409 instead of allowing a new job to retry its cache key. Tests exercise the actual HTTP routes, bounded stream helpers and Docker containers, including Redis service reachability and inspection of mandatory isolation settings.

The followup runner regressions initially reported eleven failures for image references, option-shaped Docker actions, ambient runner credentials, all five runtime-file channels, runtime size and cleanup. They now pass with real Docker and synthetic local fixtures. Additional checks cover cancellation, action timeouts, FIFO channels and unsafe-host environment compatibility.

The independent review's Dockerfile finding initially failed four focused checks for traversal, symlinks and oversized inputs. Two further regressions reproduced a resolved action-directory swap and an unsafe context link before the snapshot fix. Build and snapshot checks now cover directory swaps before and during copying, binary `COPY`, executable modes, size/depth/entry limits and FIFO rejection. The snapshot helper also passes in Linux using the cached Bun image with networking disabled and a read-only source mount. Test images and containers are removed afterward.
