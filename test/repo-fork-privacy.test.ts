import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRepo, repoDir, type Repo } from "../src/services/repos.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const users: Record<string, { id: string; token: string }> = {};
beforeAll(async () => {
  srv = await startTestServer();
  for (const username of ["sourceowner", "forkreader", "nestedreader", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username, email: `${username}@example.test`, password: "fork-privacy-password" });
    users[username] = { id: user.id, token: createToken(srv.ctx.db, user.id, { name: "test" }).token };
  }
});
afterAll(async () => { await srv.cleanup(); });

function api(actor: string | null, method: string, path: string, body?: unknown) {
  return srv.fetch(`/api/v1${path}`, { method, headers: {
    ...(actor ? { authorization: `Bearer ${users[actor]!.token}` } : {}),
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function source(name: string, visibility: "private" | "internal" | "public"): Promise<Repo> {
  const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: users.sourceowner!.id, name: "sourceowner" }, { name, visibility });
  const work = join(srv.tmp, name);
  await mkdir(work);
  await writeFile(join(work, "confidential.txt"), "original-private-bytes");
  for (const args of [["init", "--quiet", "--initial-branch=main"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--quiet", "-m", "fixture"]]) {
    const result = await runGit(args, { cwd: work });
    if (result.code) throw new Error(result.stderr);
  }
  const fetched = await runGit(["fetch", "--quiet", work, "main:refs/heads/main"], { cwd: repoDir(srv.dataDir, repo) });
  if (fetched.code) throw new Error(fetched.stderr);
  return repo;
}

async function fork(actor: string, owner: string, name: string) {
  const response = await api(actor, "POST", `/repos/${owner}/${name}/forks`);
  expect(response.status).toBe(202);
  return response.json();
}

function raw(actor: string | null, owner: string, name: string) {
  return api(actor, "GET", `/repos/${owner}/${name}/raw/main/confidential.txt`);
}

test("a read collaborator cannot publish private source bytes through a fork", async () => {
  await source("private-source", "private");
  expect((await api("sourceowner", "PUT", "/repos/sourceowner/private-source/collaborators/forkreader", { permission: "read" })).ok).toBe(true);
  await fork("forkreader", "sourceowner", "private-source");
  expect((await api("forkreader", "PATCH", "/repos/forkreader/private-source", { visibility: "public" })).status).toBe(403);
  expect((await api("forkreader", "PATCH", "/repos/forkreader/private-source", { visibility: "internal" })).status).toBe(403);
  expect((await raw(null, "forkreader", "private-source")).status).toBe(404);
  expect(await (await raw("forkreader", "forkreader", "private-source")).text()).toBe("original-private-bytes");
});

test("parent narrowing fences multilevel public forks and fork collaborators immediately", async () => {
  await source("narrowing", "public");
  await fork("forkreader", "sourceowner", "narrowing");
  await fork("nestedreader", "forkreader", "narrowing");
  expect((await raw(null, "nestedreader", "narrowing")).status).toBe(200);
  expect((await api("sourceowner", "PATCH", "/repos/sourceowner/narrowing", { visibility: "internal" })).status).toBe(200);
  expect((await raw(null, "nestedreader", "narrowing")).status).toBe(404);
  expect((await raw("outsider", "nestedreader", "narrowing")).status).toBe(200);
  expect((await api("nestedreader", "PATCH", "/repos/nestedreader/narrowing", { visibility: "public" })).status).toBe(403);
  expect((await api("sourceowner", "PATCH", "/repos/sourceowner/narrowing", { visibility: "private" })).status).toBe(200);
  for (const actor of ["forkreader", "nestedreader"]) await api("sourceowner", "PUT", `/repos/sourceowner/narrowing/collaborators/${actor}`, { permission: "read" });
  expect((await api("nestedreader", "PUT", "/repos/nestedreader/narrowing/collaborators/outsider", { permission: "read" })).status).toBe(200);
  expect((await raw("outsider", "nestedreader", "narrowing")).status).toBe(404);
  expect((await raw("nestedreader", "nestedreader", "narrowing")).status).toBe(200);
  await api("sourceowner", "DELETE", "/repos/sourceowner/narrowing/collaborators/nestedreader");
  expect((await raw("nestedreader", "nestedreader", "narrowing")).status).toBe(404);
});

test("deleting a private parent retains its audience restriction and existing authorized forks", async () => {
  await source("deleted-parent", "public");
  await fork("forkreader", "sourceowner", "deleted-parent");
  await fork("nestedreader", "forkreader", "deleted-parent");
  await api("sourceowner", "PATCH", "/repos/sourceowner/deleted-parent", { visibility: "private" });
  await api("sourceowner", "PUT", "/repos/sourceowner/deleted-parent/collaborators/forkreader", { permission: "read" });
  expect((await api("sourceowner", "DELETE", "/repos/sourceowner/deleted-parent")).status).toBe(204);
  expect((await raw(null, "forkreader", "deleted-parent")).status).toBe(404);
  expect((await raw("outsider", "forkreader", "deleted-parent")).status).toBe(404);
  expect((await raw("forkreader", "forkreader", "deleted-parent")).status).toBe(200);
  expect((await api("forkreader", "PATCH", "/repos/forkreader/deleted-parent", { visibility: "public" })).status).toBe(403);
  expect((await raw("nestedreader", "nestedreader", "deleted-parent")).status).toBe(404);
});

test("owner deletion through a database cascade cannot detach a public fork from private ancestry", async () => {
  const repo = await source("cascade-parent", "public");
  await fork("forkreader", "sourceowner", "cascade-parent");
  await api("sourceowner", "PATCH", "/repos/sourceowner/cascade-parent", { visibility: "private" });
  srv.ctx.db.query("DELETE FROM repos WHERE id = ?").run(repo.id);
  expect((await raw(null, "forkreader", "cascade-parent")).status).toBe(404);
  expect((await raw("forkreader", "forkreader", "cascade-parent")).status).toBe(404);
});
