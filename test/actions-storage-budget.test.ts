import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, rm, stat, symlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { withUploadLock } from "../src/api/upload.ts";
import { blobRoot, createArtifact, deleteArtifact, getArtifact, StorageSweeper, sweepStorage, type ArtifactRow } from "../src/services/artifacts.ts";
import * as storageQuota from "../src/services/storage-quota.ts";
import { createRepo } from "../src/services/repos.ts";
import { acquireJob, createRegistrationToken, registerRunner, type JobAssignment } from "../src/services/runners.ts";
import { createUser } from "../src/services/users.ts";
import { makeTempDir, startTestServer, type TestServer } from "./helpers.ts";

async function fixture() {
  const srv = await startTestServer();
  srv.ctx.leases.stop();
  const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "storageowner", email: "storageowner@example.test", password: "storage-password" });
  const repos = [];
  const jobs: JobAssignment[] = [];
  for (const name of ["first", "second"]) {
    const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name: user.username }, { name });
    repos.push(repo);
    const registration = createRegistrationToken(srv.ctx.db, { type: "repo", id: String(repo.id) });
    const runner = registerRunner(srv.ctx.db, registration.token, { name }).runner;
    const runId = Number(srv.ctx.db.query(`INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, ref, sha, run_number)
      VALUES (?, 'ci.yml', 'CI', '', 'push', 'refs/heads/main', ?, 1)`).run(repo.id, "a".repeat(40)).lastInsertRowid);
    srv.ctx.db.query("INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, labels_json) VALUES (?, 'job', 'job', 'Job', '[\"self-hosted\"]')").run(runId);
    jobs.push(acquireJob(srv.ctx.db, runner)!);
  }
  return { srv, repos, jobs };
}

function call(srv: TestServer, job: JobAssignment, method: string, body: unknown, service = "ArtifactService") {
  return srv.fetch(`/api/v1/actions-results/twirp/github.actions.results.api.v1.${service}/${method}`, {
    method: "POST", headers: { authorization: `Bearer ${job.token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

async function artifact(srv: TestServer, job: JobAssignment, name: string) {
  const response = await call(srv, job, "CreateArtifact", { name });
  expect(response.status).toBe(200);
  const { signed_upload_url: url } = await response.json() as { signed_upload_url: string };
  const row = srv.ctx.db.query<ArtifactRow, [number, string]>("SELECT * FROM actions_artifacts WHERE run_id = ? AND name = ?").get(job.run.id, name)!;
  return { url, row };
}

async function limits(repo: number, instance: number, work: () => Promise<void>) {
  const previous = [Bun.env.BUHTIG_ACTIONS_REPO_QUOTA_BYTES, Bun.env.BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES];
  Bun.env.BUHTIG_ACTIONS_REPO_QUOTA_BYTES = String(repo);
  Bun.env.BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES = String(instance);
  try { await work(); } finally {
    if (previous[0] === undefined) delete Bun.env.BUHTIG_ACTIONS_REPO_QUOTA_BYTES; else Bun.env.BUHTIG_ACTIONS_REPO_QUOTA_BYTES = previous[0];
    if (previous[1] === undefined) delete Bun.env.BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES; else Bun.env.BUHTIG_ACTIONS_TOTAL_QUOTA_BYTES = previous[1];
  }
}

test("DeleteArtifact removes uploaded bytes and staged blocks through the protocol", async () => {
  const { srv, jobs } = await fixture();
  try {
    const { url, row } = await artifact(srv, jobs[0]!, "deleted");
    expect((await fetch(url, { method: "PUT", body: "original" })).status).toBe(201);
    expect((await fetch(`${url}&comp=block&blockid=YQ==`, { method: "PUT", body: "block" })).status).toBe(201);
    expect((await call(srv, jobs[0]!, "DeleteArtifact", { name: row.name })).status).toBe(200);
    expect(getArtifact(srv.ctx.db, row.id)).toBeNull();
    expect(await Bun.file(row.path).exists()).toBe(false);
    expect(await stat(`${row.path}.blocks`).then(() => true, () => false)).toBe(false);
    expect((await fetch(url, { method: "PUT", body: "late" })).status).toBe(403);
  } finally { await srv.cleanup(); }
});

test("artifact deletion waits for an upload and queued uploads cannot recreate deleted bytes", async () => {
  const { srv, jobs } = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const { row, url } = await artifact(srv, jobs[0]!, "racing-delete");
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const writing = withUploadLock(row.path, async () => { entered(); await gate; await Bun.write(row.path, "last-upload"); });
    await ready;
    let deleted = false;
    const deleting = deleteArtifact(srv.ctx.db, row).then(() => { deleted = true; });
    await Bun.sleep(20);
    const waited = !deleted;
    const uploading = fetch(url, { method: "PUT", body: "queued-upload" });
    release();
    await Promise.all([writing, deleting]);
    const uploaded = await uploading;
    expect(waited).toBe(true);
    expect(uploaded.status).toBe(403);
    expect(await Bun.file(row.path).exists()).toBe(false);
  } finally { release(); await srv.cleanup(); }
});

test("repository storage counts concurrent blobs, staged blocks and replacement bytes", async () => {
  await limits(10, 100, async () => {
    const { srv, jobs } = await fixture();
    try {
      const first = await artifact(srv, jobs[0]!, "first");
      const second = await artifact(srv, jobs[0]!, "second");
      const results = await Promise.all([first, second].map(({ url }) => fetch(url, { method: "PUT", body: "123456" })));
      expect(results.map((response) => response.status).sort()).toEqual([201, 413]);
      const winner = results[0]!.status === 201 ? first : second;
      expect((await fetch(winner.url, { method: "PUT", body: "12345" })).status).toBe(413);
      expect(await Bun.file(winner.row.path).text()).toBe("123456");
      const loser = winner === first ? second : first;
      expect((await fetch(`${loser.url}&comp=block&blockid=YQ==`, { method: "PUT", body: "1234" })).status).toBe(201);
      expect((await fetch(`${loser.url}&comp=block&blockid=Yg==`, { method: "PUT", body: "x" })).status).toBe(413);
      await deleteArtifact(srv.ctx.db, winner.row);
      expect((await fetch(`${loser.url}&comp=blocklist`, { method: "PUT", body: "<BlockList><Latest>YQ==</Latest></BlockList>" })).status).toBe(201);
      expect(await Bun.file(loser.row.path).text()).toBe("1234");
    } finally { await srv.cleanup(); }
  });
});

test("instance storage includes artifacts and caches in different repositories", async () => {
  await limits(100, 10, async () => {
    const { srv, jobs } = await fixture();
    try {
      const first = await artifact(srv, jobs[0]!, "first");
      expect((await fetch(first.url, { method: "PUT", body: "123456" })).status).toBe(201);
      const response = await call(srv, jobs[1]!, "CreateCacheEntry", { key: "cache", version: "v1" }, "CacheService");
      const cache = await response.json() as { signed_upload_url: string };
      expect((await fetch(cache.signed_upload_url, { method: "PUT", body: "12345" })).status).toBe(413);
      expect((await fetch(cache.signed_upload_url, { method: "PUT", body: "1234" })).status).toBe(201);
    } finally { await srv.cleanup(); }
  });
});

test("range uploads account for staging and preserve the previous cache on rejection", async () => {
  await limits(10, 100, async () => {
    const { srv, jobs } = await fixture();
    try {
      const response = await call(srv, jobs[0]!, "CreateCacheEntry", { key: "range", version: "v1" }, "CacheService");
      const { signed_upload_url: url } = await response.json() as { signed_upload_url: string };
      expect((await fetch(url, { method: "PUT", body: "1234" })).status).toBe(201);
      const id = /\/caches\/(\d+)/.exec(url)![1]!;
      const patched = await srv.fetch(`/api/v1/actions-cache/_apis/artifactcache/caches/${id}`, {
        method: "PATCH", headers: { authorization: `Bearer ${jobs[0]!.token}`, "content-range": "bytes 4-6/7" }, body: "567",
      });
      expect(patched.status).toBe(413);
      const cache = srv.ctx.db.query<{ path: string }, [string]>("SELECT path FROM actions_caches WHERE id = ?").get(id)!;
      expect(await Bun.file(cache.path).text()).toBe("1234");
    } finally { await srv.cleanup(); }
  });
});

test("reconciliation removes old cascade orphans but preserves recent files, live uploads and symlinks", async () => {
  const { srv, repos, jobs } = await fixture();
  try {
    const stale = await createArtifact(srv.ctx.db, srv.dataDir, { repoId: repos[0]!.id, runId: jobs[0]!.run.id, name: "orphan" });
    await Bun.write(stale.path, "orphan-bytes");
    await mkdir(`${stale.path}.blocks`);
    await Bun.write(join(`${stale.path}.blocks`, "a".repeat(64)), "abandoned-block");
    const old = new Date(Date.now() - 2 * 86_400_000);
    await utimes(stale.path, old, old);
    await utimes(join(`${stale.path}.blocks`, "a".repeat(64)), old, old);
    await utimes(`${stale.path}.blocks`, old, old);
    srv.ctx.db.query("DELETE FROM workflow_runs WHERE id = ?").run(jobs[0]!.run.id);
    const recent = join(blobRoot(srv.dataDir), String(repos[0]!.id), "artifacts", crypto.randomUUID());
    await Bun.write(recent, "recent");
    const outside = join(srv.tmp, "outside");
    await mkdir(outside);
    await Bun.write(join(outside, "keep"), "outside-bytes");
    await symlink(outside, join(blobRoot(srv.dataDir), "999"));
    const live = await artifact(srv, jobs[1]!, "live");
    srv.ctx.db.query("UPDATE actions_artifacts SET created_at = '2000-01-01', expires_at = '2000-01-01' WHERE id = ?").run(live.row.id);
    await withUploadLock(live.row.path, async () => {
      await sweepStorage(srv.ctx.db, new Date(), srv.dataDir);
      expect(getArtifact(srv.ctx.db, live.row.id)).not.toBeNull();
    });
    expect(await Bun.file(stale.path).exists()).toBe(false);
    expect(await stat(`${stale.path}.blocks`).then(() => true, () => false)).toBe(false);
    expect(await Bun.file(recent).text()).toBe("recent");
    expect(await Bun.file(join(outside, "keep")).text()).toBe("outside-bytes");
  } finally { await srv.cleanup(); }
});

test("server shutdown drains a paused storage sweep before closing its database", async () => {
  const { srv, repos, jobs } = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  const original = storageQuota.storedFiles;
  let paused = false;
  const files = spyOn(storageQuota, "storedFiles").mockImplementation(async function* (...args) {
    for await (const file of original(...args)) {
      if (!paused) { paused = true; entered(); await gate; }
      yield file;
    }
  });
  const errors: unknown[][] = [];
  const logged = spyOn(console, "error").mockImplementation((...args) => { errors.push(args); });
  let stopping: Promise<void> | undefined;
  try {
    const orphan = await createArtifact(srv.ctx.db, srv.dataDir, { repoId: repos[0]!.id, runId: jobs[0]!.run.id, name: "shutdown-orphan" });
    await Bun.write(orphan.path, "old orphan");
    const old = new Date(Date.now() - 2 * 86_400_000);
    await utimes(orphan.path, old, old);
    srv.ctx.db.query("DELETE FROM actions_artifacts WHERE id = ?").run(orphan.id);
    await srv.ctx.storage.stop();
    srv.ctx.storage = new StorageSweeper(srv.ctx.db, 5, srv.dataDir);
    srv.ctx.storage.start();
    await ready;
    let stopped = false;
    stopping = srv.stop().then(() => { stopped = true; });
    await Bun.sleep(20);
    const drained = !stopped;
    release();
    await stopping;
    await Bun.sleep(10);
    expect(drained).toBe(true);
    expect(errors).toEqual([]);
    expect(await Bun.file(orphan.path).exists()).toBe(false);
  } finally {
    release();
    if (stopping) await stopping; else await srv.stop();
    files.mockRestore();
    logged.mockRestore();
    await rm(srv.tmp, { recursive: true, force: true });
  }
});

test("scheduled reconciliation advances past a large prefix of recent files", async () => {
  const dataDir = await makeTempDir("buhtig-orphan-batch-");
  const folder = join(dataDir, "actions-blobs", "1", "artifacts");
  const db = new Database(":memory:");
  db.run(`CREATE TABLE actions_artifacts (id INTEGER PRIMARY KEY, path TEXT, expires_at TEXT, finalized INTEGER, created_at TEXT);
    CREATE TABLE actions_caches (id INTEGER PRIMARY KEY, path TEXT, last_used_at TEXT, finalized INTEGER, created_at TEXT)`);
  const sweeper = new StorageSweeper(db, 3_600_000, dataDir);
  try {
    await mkdir(folder, { recursive: true });
    const paths = Array.from({ length: 10_002 }, () => join(folder, crypto.randomUUID()));
    for (let start = 0; start < paths.length; start += 64) {
      await Promise.all(paths.slice(start, start + 64).map((path) => Bun.write(path, "x")));
    }
    const prefix = new Set<string>();
    for await (const file of storageQuota.storedFiles(dataDir)) {
      prefix.add(file.path);
      if (prefix.size === 10_000) break;
    }
    const orphan = paths.find((path) => !prefix.has(path))!;
    const old = new Date(Date.now() - 2 * 86_400_000);
    await utimes(orphan, old, old);
    await sweepStorage(db, new Date(), dataDir, true);
    expect(await Bun.file(orphan).exists()).toBe(true);
    await sweepStorage(db, new Date(), dataDir, true);
    expect(await Bun.file(orphan).exists()).toBe(false);
  } finally {
    await sweeper.stop();
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);
