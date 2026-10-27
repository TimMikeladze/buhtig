import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runAdmin } from "../src/admin.ts";
import { openData, openDb } from "../src/db/index.ts";
import { migrateRepoStorage, publishRepoStorage } from "../src/git/storage.ts";
import { runMirror } from "../src/mirror-cli.ts";
import { runSearch } from "../src/search-cli.ts";
import { createRepo, repoDir } from "../src/services/repos.ts";
import { ensureSearch } from "../src/services/search-index.ts";
import { createUser } from "../src/services/users.ts";
import { makeTempDir, runGit, startTestServer } from "./helpers.ts";

const output = { out(_line: string) {}, err(_line: string) {} };

async function legacyFixture() {
  const tmp = await makeTempDir("buhtig-storage-followup-");
  const dataDir = join(tmp, "data");
  await mkdir(dataDir);
  const dbPath = join(dataDir, "buhtig.db");
  const { db, auth } = await openData(dbPath);
  ensureSearch(db);
  const user = await createUser(auth, db, { username: "legacyowner", email: "legacy@example.test", password: "legacy-password" });
  const repo = await createRepo(db, dataDir, { kind: "user", id: user.id, name: user.username }, { name: "notes", visibility: "public" });
  const work = join(tmp, "work");
  await mkdir(work);
  await writeFile(join(work, "README.md"), "preserved legacy contents\n");
  for (const args of [["init", "--quiet", "--initial-branch=main"], ["add", "."], ["-c", "user.name=Review", "-c", "user.email=review@example.test", "commit", "--quiet", "-m", "fixture"]]) {
    const result = await runGit(args, { cwd: work });
    if (result.code) throw new Error(result.stderr);
  }
  const fetched = await runGit(["fetch", "--quiet", work, "main:refs/heads/main"], { cwd: repoDir(dataDir, repo) });
  if (fetched.code) throw new Error(fetched.stderr);
  const legacy = join(dataDir, "repos", "legacyowner", "notes.git");
  await mkdir(join(legacy, ".."), { recursive: true });
  await rename(repoDir(dataDir, repo), legacy);
  db.query("DELETE FROM settings WHERE key = ?").run(`repo_storage:${repo.id}`);
  db.close();
  return { tmp, dataDir, dbPath, legacy, repo, work, cleanup: () => rm(tmp, { recursive: true, force: true }) };
}

test("backup does not migrate its source and copied legacy repositories restore with its database", async () => {
  const fixture = await legacyFixture();
  try {
    const backup = join(fixture.tmp, "backup");
    await mkdir(backup);
    await cp(join(fixture.dataDir, "repos"), join(backup, "repos"), { recursive: true });
    await runAdmin(["backup", join(backup, "buhtig.db"), "--data", fixture.dataDir], output);
    expect(await Bun.file(join(fixture.legacy, "HEAD")).exists()).toBe(true);
    const source = new Database(fixture.dbPath, { readonly: true });
    try { expect(source.query("SELECT 1 FROM settings WHERE key = ?").get(`repo_storage:${fixture.repo.id}`)).toBeNull(); } finally { source.close(); }
    const restored = await openData(join(backup, "buhtig.db"));
    try {
      const file = await runGit(["show", "main:README.md"], { cwd: repoDir(backup, fixture.repo) });
      expect(file.code).toBe(0);
      expect(file.stdout).toBe("preserved legacy contents\n");
    } finally { restored.db.close(); }
  } finally { await fixture.cleanup(); }
});

test("backup succeeds even when a legacy migration needs manual identity repair", async () => {
  const fixture = await legacyFixture();
  try {
    const source = new Database(fixture.dbPath);
    source.query("UPDATE user SET displayUsername = 'ambiguousowner' WHERE username = 'legacyowner'").run();
    source.close();
    const target = join(fixture.tmp, "repair-backup.db");
    await runAdmin(["backup", target, "--data", fixture.dataDir], output);
    const backup = new Database(target, { readonly: true });
    try { expect(backup.query("SELECT displayUsername FROM user WHERE username = 'legacyowner'").get()).toEqual({ displayUsername: "ambiguousowner" }); } finally { backup.close(); }
    expect(await Bun.file(join(fixture.legacy, "HEAD")).exists()).toBe(true);
  } finally { await fixture.cleanup(); }
});

test("standalone mirror sync migrates legacy storage before reading Git data", async () => {
  const fixture = await legacyFixture();
  const upstream = await startTestServer();
  try {
    const user = await createUser(upstream.ctx.auth, upstream.ctx.db, { username: "upstream", email: "upstream@example.test", password: "upstream-password" });
    const repo = await createRepo(upstream.ctx.db, upstream.dataDir, { kind: "user", id: user.id, name: user.username }, { name: "notes", visibility: "public" });
    const copied = await runGit(["fetch", "--quiet", fixture.work, "main:refs/heads/main"], { cwd: repoDir(upstream.dataDir, repo) });
    if (copied.code) throw new Error(copied.stderr);
    const db = openDb(fixture.dbPath);
    db.query("INSERT INTO mirrors (repo_id, url, mode) VALUES (?, ?, 'full')").run(fixture.repo.id, `${upstream.url}/upstream/notes.git`);
    db.close();
    await runMirror(["sync", "legacyowner/notes", "--data", fixture.dataDir], output);
    expect(await Bun.file(join(repoDir(fixture.dataDir, fixture.repo), "HEAD")).exists()).toBe(true);
    expect((await runGit(["show", "main:README.md"], { cwd: repoDir(fixture.dataDir, fixture.repo) })).stdout).toBe("preserved legacy contents\n");
  } finally { await upstream.cleanup(); await fixture.cleanup(); }
});

test("standalone search reindex initializes legacy storage before indexing code", async () => {
  const fixture = await legacyFixture();
  try {
    await runSearch(["reindex", "--data", fixture.dataDir]);
    const db = new Database(fixture.dbPath, { readonly: true });
    try { expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM search_code").get()?.n).toBe(1); } finally { db.close(); }
  } finally { await fixture.cleanup(); }
});

test("concurrent storage migrations recheck state after serialization", async () => {
  const fixture = await legacyFixture();
  const first = openDb(fixture.dbPath), second = openDb(fixture.dbPath);
  try {
    const results = await Promise.allSettled([migrateRepoStorage(first, fixture.dataDir), migrateRepoStorage(second, fixture.dataDir)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await Bun.file(join(repoDir(fixture.dataDir, fixture.repo), "HEAD")).exists()).toBe(true);
  } finally { first.close(); second.close(); await fixture.cleanup(); }
});

test("concurrent publication callers resume one staged repository without a rename race", async () => {
  const fixture = await legacyFixture();
  const initialized = await openData(fixture.dbPath);
  const stage = crypto.randomUUID();
  try {
    const staging = join(fixture.dataDir, "repos", ".by-id", ".staging", `${stage}.git`);
    await rename(repoDir(fixture.dataDir, fixture.repo), staging);
    initialized.db.query("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ stage }), `repo_storage:${fixture.repo.id}`);
  } finally { initialized.db.close(); }
  const first = openDb(fixture.dbPath), second = openDb(fixture.dbPath);
  try {
    const results = await Promise.allSettled([publishRepoStorage(first, fixture.dataDir, fixture.repo.id), publishRepoStorage(second, fixture.dataDir, fixture.repo.id)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect((await runGit(["show", "main:README.md"], { cwd: repoDir(fixture.dataDir, fixture.repo) })).stdout).toBe("preserved legacy contents\n");
  } finally { first.close(); second.close(); await fixture.cleanup(); }
});
