import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openData } from "../src/db/index.ts";
import { acquireJob, createRegistrationToken, finishJob, registerRunner, type ScopeType } from "../src/services/runners.ts";
import { getJob } from "../src/services/runs.ts";
import { ensureSearch } from "../src/services/search-index.ts";
import { createUser } from "../src/services/users.ts";

let db: Database;
let ownRepo: number;
let otherRepo: number;
let orgRepo: number;
const organization = "queue-org";

beforeAll(async () => {
  const data = await openData(":memory:");
  db = data.db;
  ensureSearch(db);
  const user = await createUser(data.auth, db, { username: "queue-owner", email: "queue-owner@example.test", password: "queue-password" });
  ownRepo = Number(db.query("INSERT INTO repos(owner_user_id,name) VALUES(?,'own')").run(user.id).lastInsertRowid);
  otherRepo = Number(db.query("INSERT INTO repos(owner_user_id,name) VALUES(?,'other')").run(user.id).lastInsertRowid);
  db.query("INSERT INTO organization(id,name,slug,createdAt) VALUES(?,'Queue','queue',?)").run(organization, new Date().toISOString());
  orgRepo = Number(db.query("INSERT INTO repos(owner_org_id,name) VALUES(?,'org')").run(organization).lastInsertRowid);
});
beforeEach(() => { db.run("DELETE FROM workflow_runs"); db.run("DELETE FROM runners"); });
afterAll(() => { db.close(); });

function runner(type: ScopeType, id: string | null, labels = ["linux"]) {
  const registration = createRegistrationToken(db, { type, id });
  return registerRunner(db, registration.token, { name: "queue-runner", labels }).runner;
}
function run(repoId: number) {
  return Number(db.query(`INSERT INTO workflow_runs(repo_id,workflow_path,workflow_name,workflow_content,event,ref,head_branch,sha,run_number,secrets_allowed)
    VALUES(?,'ci.yml','CI','','push','refs/heads/main','main',?,1,0)`).run(repoId, "a".repeat(40)).lastInsertRowid);
}
function job(runId: number, name: string, labels = ["self-hosted", "linux"], needs: string[] = [], group: string | null = null) {
  return Number(db.query("INSERT INTO workflow_jobs(run_id,job_key,leg_id,name,labels_json,needs_json,concurrency_group) VALUES(?,?,?,?,?,?,?)")
    .run(runId, name, name, name, JSON.stringify(labels), JSON.stringify(needs), group).lastInsertRowid);
}
function prefix(runId: number, options: { labels?: string[]; needs?: string[]; group?: string } = {}) {
  db.transaction(() => { for (let i = 0; i < 250; i++) job(runId, `blocked-${i}`, options.labels, options.needs, options.group); })();
}

test.each(["repo", "org"] as const)("a %s runner reaches its work behind unrelated repository jobs", (scope) => {
  prefix(run(otherRepo));
  const target = scope === "repo" ? ownRepo : orgRepo;
  const wanted = job(run(target), "eligible");
  const registered = runner(scope, scope === "repo" ? String(ownRepo) : organization);
  expect(acquireJob(db, registered)?.job.id).toBe(wanted);
});

test("an instance runner reaches work behind unsupported labels", () => {
  const runId = run(ownRepo);
  prefix(runId, { labels: ["unavailable-os"] });
  const wanted = job(runId, "eligible", ["SELF-HOSTED", "LINUX"]);
  expect(acquireJob(db, runner("instance", null))?.job.id).toBe(wanted);
});

test("Unicode labels use the same case matching at registration and acquisition", () => {
  const wanted = job(run(ownRepo), "unicode", ["SELF-HOSTED", "LINÜX"]);
  expect(acquireJob(db, runner("repo", String(ownRepo), ["LINÜX"]))?.job.id).toBe(wanted);
});

test("keyset traversal reaches jobs beyond a page of unmet dependencies", () => {
  const runId = run(ownRepo);
  job(runId, "prerequisite", ["unavailable-os"]);
  prefix(runId, { needs: ["prerequisite"] });
  const wanted = job(runId, "independent");
  expect(acquireJob(db, runner("repo", String(ownRepo)))?.job.id).toBe(wanted);
});

test("blocked job concurrency does not hide an independent job", () => {
  const registered = runner("repo", String(ownRepo));
  const runId = run(ownRepo);
  const holder = job(runId, "holder", undefined, [], "deploy");
  expect(acquireJob(db, registered)?.job.id).toBe(holder);
  prefix(runId, { group: "deploy" });
  const wanted = job(runId, "independent");
  expect(acquireJob(db, registered)?.job.id).toBe(wanted);
});

test("false conditions resolve without matching labels so dependent work can proceed", () => {
  const runId = run(ownRepo);
  const skipped = job(runId, "guarded", ["unavailable-os"]);
  db.query("UPDATE workflow_jobs SET if_expr='false' WHERE id=?").run(skipped);
  const wanted = job(runId, "dependent", undefined, ["guarded"]);
  expect(acquireJob(db, runner("repo", String(ownRepo)))?.job.id).toBe(wanted);
  expect(getJob(db, skipped)).toMatchObject({ status: "completed", conclusion: "skipped" });
});

test("push conditions retain the branch context supplied to the runner", () => {
  const wanted = job(run(ownRepo), "push-context");
  db.query("UPDATE workflow_jobs SET if_expr=? WHERE id=?").run("github.base_ref == 'main'", wanted);
  expect(acquireJob(db, runner("repo", String(ownRepo)))?.job.id).toBe(wanted);
});

test("oldest eligible work is claimed once and other repositories progress", () => {
  const first = job(run(ownRepo), "first");
  const second = job(run(otherRepo), "second");
  const one = runner("instance", null);
  const two = runner("instance", null);
  expect(acquireJob(db, one)?.job.id).toBe(first);
  expect(acquireJob(db, two)?.job.id).toBe(second);
  expect(acquireJob(db, one)).toBeNull();
  finishJob(db, first, { conclusion: "success" });
  finishJob(db, second, { conclusion: "success" });
  expect(acquireJob(db, two)).toBeNull();
});
