import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

/** Renaming and transferring preserve the immutable storage path. */
let srv: TestServer;
const tokens: Record<string, string> = {};

const api = (who: string, method: string, path: string, body?: unknown) =>
  srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
// biome-ignore lint/suspicious/noExplicitAny: test helper
const j = async (r: Response): Promise<any> => r.json();
const dirOf = (owner: string, name: string) => repoDir(srv.dataDir, getRepo(srv.ctx.db, owner, name)!);
let stableDir: string;

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["mover", "other"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: `password-${name}` });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  expect((await api("mover", "POST", "/user/repos", { name: "before" })).status).toBe(201);
  stableDir = dirOf("mover", "before");
  expect((await api("mover", "POST", "/orgs", { name: "dest" })).status).toBe(201);
});
afterAll(() => srv.cleanup());

describe("rename and transfer", () => {
  test("renaming preserves storage and the old name 404s", async () => {
    const res = await api("mover", "PATCH", "/repos/mover/before", { name: "after" });
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ name: "after", full_name: "mover/after" });
    expect(existsSync(dirOf("mover", "after"))).toBe(true);
    expect(dirOf("mover", "after")).toBe(stableDir);
    expect((await api("mover", "GET", "/repos/mover/before")).status).toBe(404);

    // git still works against the new path.
    const info = await srv.fetch("/mover/after.git/info/refs?service=git-upload-pack", {
      headers: { authorization: `Basic ${btoa(`mover:${tokens.mover}`)}` },
    });
    expect(info.status).toBe(200);
  });

  test("a rename onto a name the owner already uses is a conflict", async () => {
    expect((await api("mover", "POST", "/user/repos", { name: "taken" })).status).toBe(201);
    expect((await api("mover", "PATCH", "/repos/mover/after", { name: "taken" })).status).toBe(409);
    expect(existsSync(dirOf("mover", "after"))).toBe(true);
  });

  test("transferring to an org the caller owns preserves storage and updates grants", async () => {
    const res = await api("mover", "POST", "/repos/mover/after/transfer", { owner: "dest" });
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ owner: "dest", owner_type: "org", full_name: "dest/after", permission: "admin" });
    expect(existsSync(dirOf("dest", "after"))).toBe(true);
    expect(dirOf("dest", "after")).toBe(stableDir);

    const clone = await runGit(["clone", `${srv.url.replace("http://", `http://mover:${tokens.mover}@`)}/dest/after.git`, join(srv.tmp, "clone")]);
    expect(clone.code).toBe(0);
  });

  test("you cannot transfer into somewhere you do not own", async () => {
    expect((await api("mover", "POST", "/repos/dest/after/transfer", { owner: "other" })).status).toBe(403);
    expect((await api("mover", "POST", "/repos/dest/after/transfer", { owner: "nobody" })).status).toBe(404);
    // And a non-admin cannot transfer at all: the repo is invisible to them.
    expect((await api("other", "POST", "/repos/dest/after/transfer", { owner: "other" })).status).toBe(404);
  });
});
