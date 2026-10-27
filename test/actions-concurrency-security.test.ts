import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openData } from "../src/db/index.ts";
import { acquireJob, createRegistrationToken, finishJob, heartbeat, registerRunner } from "../src/services/runners.ts";
import { getJob, getRun } from "../src/services/runs.ts";
import { ensureSearch } from "../src/services/search-index.ts";
import { createUser } from "../src/services/users.ts";

let db: Database;
let firstRepo: number;
let secondRepo: number;

beforeAll(async () => {
  const data = await openData(":memory:");
  db = data.db;
  ensureSearch(db);
  for (const username of ["concurrency-first", "concurrency-second"]) {
    const user = await createUser(data.auth, db, { username, email: `${username}@example.test`, password: "concurrency-password" });
    const id = Number(db.query("INSERT INTO repos (owner_user_id, name) VALUES (?, 'deploy')").run(user.id).lastInsertRowid);
    if (firstRepo === undefined) firstRepo = id;
    else secondRepo = id;
  }
});

beforeEach(() => {
  db.run("DELETE FROM workflow_runs");
  db.run("DELETE FROM runners");
});

afterAll(() => { db.close(); });

function runner(repoId: number, name: string) {
  const { token } = createRegistrationToken(db, { type: "repo", id: String(repoId) });
  return registerRunner(db, token, { name }).runner;
}

function queue(repoId: number, cancelInProgress = false) {
  const runId = Number(db.query(
    `INSERT INTO workflow_runs (repo_id, workflow_path, workflow_name, workflow_content, event, ref, sha, run_number, secrets_allowed)
     VALUES (?, '.github/workflows/deploy.yml', 'Deploy', '', 'push', 'refs/heads/main', ?, 1, 0)`,
  ).run(repoId, "a".repeat(40)).lastInsertRowid);
  const jobId = Number(db.query(
    `INSERT INTO workflow_jobs (run_id, job_key, leg_id, name, labels_json, concurrency_group, cancel_in_progress)
     VALUES (?, 'ship', 'ship', 'Ship', '["self-hosted"]', 'shared-hardware', ?)`,
  ).run(runId, cancelInProgress ? 1 : 0).lastInsertRowid);
  return { runId, jobId };
}

test.each([["disabled", false], ["enabled", true]] as const)("equal groups in different repositories stay independent with cancel-in-progress %s", (_, cancelInProgress) => {
  const first = queue(firstRepo);
  const firstRunner = runner(firstRepo, "first");
  const held = acquireJob(db, firstRunner)!;
  expect(held.job.id).toBe(first.jobId);

  const second = queue(secondRepo, cancelInProgress);
  const next = acquireJob(db, runner(secondRepo, "second"));
  expect(next?.job.id).toBe(second.jobId);
  expect(heartbeat(db, held.job, firstRunner).cancelled).toBe(false);
  expect(getJob(db, first.jobId)).toMatchObject({ status: "in_progress", error: null });
  expect(getRun(db, first.runId)?.status).toBe("in_progress");
});

test("equal groups in one repository wait until the running job completes", () => {
  const first = queue(firstRepo);
  const firstRunner = runner(firstRepo, "first");
  const held = acquireJob(db, firstRunner)!;
  expect(held.job.id).toBe(first.jobId);

  const second = queue(firstRepo);
  const secondRunner = runner(firstRepo, "second");
  expect(acquireJob(db, secondRunner)).toBeNull();
  expect(getJob(db, second.jobId)?.status).toBe("queued");
  expect(heartbeat(db, held.job, firstRunner).cancelled).toBe(false);

  finishJob(db, first.jobId, { conclusion: "success" });
  expect(acquireJob(db, secondRunner)?.job.id).toBe(second.jobId);
});

test("cancel-in-progress still cancels an equal group in the same repository", () => {
  const first = queue(firstRepo);
  const firstRunner = runner(firstRepo, "first");
  const held = acquireJob(db, firstRunner)!;
  expect(held.job.id).toBe(first.jobId);

  const second = queue(firstRepo, true);
  expect(acquireJob(db, runner(firstRepo, "second"))?.job.id).toBe(second.jobId);
  expect(heartbeat(db, held.job, firstRunner).cancelled).toBe(true);

  finishJob(db, first.jobId, { conclusion: "cancelled" });
  expect(getRun(db, first.runId)).toMatchObject({ status: "completed", conclusion: "cancelled" });
  expect(getJob(db, second.jobId)?.status).toBe("in_progress");
});
