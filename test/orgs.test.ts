import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { getRepo, repoDir } from "../src/services/repos.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};

const as = (who: string | null): Record<string, string> => (who ? { authorization: `Bearer ${tokens[who]}` } : {});
async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...as(who), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => r.json();

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "tara", "sam", "outsider", "root"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name, isAdmin: name === "root" });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
});
afterAll(() => srv.cleanup());

describe("org owner, team member, outsider", () => {
  let teamId: number;

  test("an org owner creates an org, a team and a private repo, and grants the team read", async () => {
    const org = await api("olivia", "POST", "/orgs", { name: "acme", description: "Acme Inc" });
    expect(org.status).toBe(201);
    expect(await j(org)).toMatchObject({ name: "acme", description: "Acme Inc" });

    const team = await api("olivia", "POST", "/orgs/acme/teams", { name: "eng" });
    expect(team.status).toBe(201);
    teamId = (await j(team)).id;

    const repo = await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
    expect(repo.status).toBe(201);
    expect(await j(repo)).toMatchObject({ full_name: "acme/widgets", visibility: "private", default_branch: "main", permission: "admin" });
    expect(existsSync(join(repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!), "HEAD"))).toBe(true);

    expect((await api("olivia", "PUT", `/teams/${teamId}/members/tara`)).status).toBe(200);
    const grant = await api("olivia", "PUT", `/teams/${teamId}/repos/acme/widgets`, { permission: "read" });
    expect(grant.status).toBe(200);
    expect(await j(grant)).toMatchObject({ owner: "acme", name: "widgets", permission: "read" });
  });

  test("the team member can read the repo but not administer it", async () => {
    const res = await api("tara", "GET", "/repos/acme/widgets");
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ full_name: "acme/widgets", permission: "read" });

    expect((await api("tara", "PATCH", "/repos/acme/widgets", { visibility: "public" })).status).toBe(403);
    expect((await api("tara", "DELETE", "/repos/acme/widgets")).status).toBe(403);
    expect((await api("tara", "PUT", "/repos/acme/widgets/collaborators/sam", { permission: "read" })).status).toBe(403);
    expect((await api("tara", "GET", "/repos/acme/widgets/collaborators")).status).toBe(403);
    expect((await api("tara", "POST", "/orgs/acme/repos", { name: "nope" })).status).toBe(403);
    expect((await api("tara", "POST", `/orgs/acme/teams`, { name: "nope" })).status).toBe(403);
    expect((await api("tara", "PUT", `/teams/${teamId}/members/sam`)).status).toBe(403);
    // Teams are visible to org members.
    expect((await api("tara", "GET", `/teams/${teamId}/repos`)).status).toBe(200);
  });

  test("an outsider gets 404 on a private repo, for GET and every write; anonymous too", async () => {
    for (const who of ["outsider", null]) {
      expect((await api(who, "GET", "/repos/acme/widgets")).status).toBe(404);
      expect((await api(who, "PATCH", "/repos/acme/widgets", { description: "x" })).status).toBe(404);
      expect((await api(who, "DELETE", "/repos/acme/widgets")).status).toBe(404);
      expect((await api(who, "GET", "/repos/acme/widgets/collaborators")).status).toBe(404);
    }
    const missing = await api("outsider", "GET", "/repos/acme/nothing-here");
    expect(missing.status).toBe(404);
    expect(await j(await api("outsider", "GET", "/repos/acme/widgets"))).toEqual(await j(missing));
    // Names that would escape the repos dir are just not found.
    expect((await api("outsider", "GET", "/repos/..%2Fetc/passwd")).status).toBe(404);
    expect((await api("outsider", "GET", "/orgs/acme/teams")).status).toBe(403);
    expect((await api("outsider", "GET", `/teams/${teamId}`)).status).toBe(404);
  });

  test("listings only include repos the caller can read", async () => {
    const mine = await j(await api("tara", "GET", "/user/repos"));
    expect(mine.map((r: { full_name: string }) => r.full_name)).toEqual(["acme/widgets"]);
    expect(await j(await api("outsider", "GET", "/user/repos"))).toEqual([]);
    expect(await j(await api("outsider", "GET", "/orgs/acme/repos"))).toEqual([]);
    expect(await j(await api(null, "GET", "/orgs/acme/repos"))).toEqual([]);
    expect((await j(await api("olivia", "GET", "/orgs/acme/repos"))).length).toBe(1);
  });

  test("changing the team grant changes what members can do; revoking removes access", async () => {
    await api("olivia", "PUT", `/teams/${teamId}/repos/acme/widgets`, { permission: "admin" });
    expect((await j(await api("tara", "GET", "/repos/acme/widgets"))).permission).toBe("admin");
    const patched = await api("tara", "PATCH", "/repos/acme/widgets", { description: "the widgets" });
    expect(patched.status).toBe(200);
    expect((await j(patched)).description).toBe("the widgets");

    expect((await api("olivia", "DELETE", `/teams/${teamId}/repos/acme/widgets`)).status).toBe(204);
    expect((await api("tara", "GET", "/repos/acme/widgets")).status).toBe(404);
    expect((await api("olivia", "PUT", `/teams/${teamId}/repos/acme/widgets`, { permission: "read" })).status).toBe(200);
    expect((await api("olivia", "DELETE", `/teams/${teamId}/members/tara`)).status).toBe(204);
    expect((await api("tara", "GET", "/repos/acme/widgets")).status).toBe(404);
  });

  test("a team member not yet in the org joins as a plain member, who gets nothing by itself", async () => {
    await api("olivia", "PUT", `/teams/${teamId}/members/sam`);
    const members = await j(await api("olivia", "GET", "/orgs/acme/members"));
    expect(members).toContainEqual(expect.objectContaining({ username: "sam", role: "member" }));
    await api("olivia", "DELETE", `/teams/${teamId}/repos/acme/widgets`);
    expect((await api("sam", "GET", "/repos/acme/widgets")).status).toBe(404);
    // Removing an org member takes them off its teams.
    expect((await api("olivia", "DELETE", "/orgs/acme/members/sam")).status).toBe(204);
    expect(await j(await api("olivia", "GET", `/teams/${teamId}/members`))).toEqual([]);
  });
});

describe("visibility and collaborators", () => {
  test("internal is readable by signed-in users only; public by anyone", async () => {
    expect((await api("olivia", "POST", "/user/repos", { name: "notes", visibility: "internal" })).status).toBe(201);
    expect((await api("outsider", "GET", "/repos/olivia/notes")).status).toBe(200);
    expect((await api(null, "GET", "/repos/olivia/notes")).status).toBe(404);
    const write = await api("outsider", "PATCH", "/repos/olivia/notes", { description: "x" });
    expect(write.status).toBe(403);

    expect((await api("olivia", "PATCH", "/repos/olivia/notes", { visibility: "public" })).status).toBe(200);
    expect((await api(null, "GET", "/repos/olivia/notes")).status).toBe(200);
    // Anonymous below the needed level is asked to sign in.
    expect((await api(null, "PATCH", "/repos/olivia/notes", { description: "x" })).status).toBe(401);
    // Public repos are not "yours" just because you can read them.
    expect(await j(await api("outsider", "GET", "/user/repos"))).toEqual([]);
    expect((await j(await api(null, "GET", "/users/olivia/repos"))).map((r: { name: string }) => r.name)).toEqual(["notes"]);
  });

  test("collaborators get the level they were given", async () => {
    await api("olivia", "POST", "/user/repos", { name: "secret" });
    expect((await api("sam", "GET", "/repos/olivia/secret")).status).toBe(404);
    const put = await api("olivia", "PUT", "/repos/olivia/secret/collaborators/sam", { permission: "write" });
    expect(put.status).toBe(200);
    expect(await j(put)).toMatchObject({ username: "sam", permission: "write" });
    expect((await j(await api("sam", "GET", "/repos/olivia/secret"))).permission).toBe("write");
    expect((await api("sam", "PATCH", "/repos/olivia/secret", { description: "x" })).status).toBe(403);
    expect((await api("sam", "GET", "/repos/olivia/secret/collaborators")).status).toBe(200);
    expect((await api("olivia", "PUT", "/repos/olivia/secret/collaborators/olivia", { permission: "read" })).status).toBe(400);
    expect((await api("olivia", "PUT", "/repos/olivia/secret/collaborators/ghost", { permission: "read" })).status).toBe(404);
    expect((await api("olivia", "DELETE", "/repos/olivia/secret/collaborators/sam")).status).toBe(204);
    expect((await api("sam", "GET", "/repos/olivia/secret")).status).toBe(404);
    expect((await api("olivia", "DELETE", "/repos/olivia/secret/collaborators/sam")).status).toBe(404);
  });

  test("owner names resolve case-insensitively to the canonical path", async () => {
    const res = await api("olivia", "GET", "/repos/OLIVIA/Secret");
    expect(res.status).toBe(200);
    expect((await j(res)).full_name).toBe("olivia/secret");
  });
});

describe("repos: create, update, delete", () => {
  test("validation and conflicts", async () => {
    expect((await api("olivia", "POST", "/user/repos", { name: "secret" })).status).toBe(409);
    expect((await api("olivia", "POST", "/user/repos", { name: "SECRET" })).status).toBe(409);
    for (const name of ["..", "a/b", "x.git", "has space", ".", "-x/../y"]) {
      expect((await api("olivia", "POST", "/user/repos", { name })).status).toBe(400);
    }
    expect((await api("olivia", "POST", "/user/repos", { name: "ok", visibility: "secret" })).status).toBe(400);
    expect((await api("olivia", "POST", "/user/repos", { name: "ok", default_branch: "bad..branch" })).status).toBe(400);
    expect((await api(null, "POST", "/user/repos", { name: "anon" })).status).toBe(401);
    expect(getRepo(srv.ctx.db, "olivia", "ok")).toBe(null);
  });

  test("a custom default branch sets HEAD; updating the default branch moves it", async () => {
    const res = await api("olivia", "POST", "/user/repos", { name: "trunk", default_branch: "trunk" });
    expect((await j(res)).default_branch).toBe("trunk");
    const head = () => Bun.file(join(repoDir(srv.dataDir, getRepo(srv.ctx.db, "olivia", "trunk")!), "HEAD")).text();
    expect(await head()).toContain("refs/heads/trunk");
    const upd = await api("olivia", "PATCH", "/repos/olivia/trunk", { default_branch: "develop" });
    expect((await j(upd)).default_branch).toBe("develop");
    expect(await head()).toContain("refs/heads/develop");
  });

  test("deleting a repo removes the row and the directory", async () => {
    await api("olivia", "POST", "/user/repos", { name: "tmp" });
    const dir = repoDir(srv.dataDir, getRepo(srv.ctx.db, "olivia", "tmp")!);
    expect(existsSync(dir)).toBe(true);
    expect((await api("olivia", "DELETE", "/repos/olivia/tmp")).status).toBe(204);
    expect(existsSync(dir)).toBe(false);
    expect((await api("olivia", "GET", "/repos/olivia/tmp")).status).toBe(404);
  });

  test("site admin status does not bypass repo permissions", async () => {
    expect((await api("root", "GET", "/repos/acme/widgets")).status).toBe(404);
  });
});

describe("orgs and members", () => {
  test("names share a namespace with users", async () => {
    expect((await api("olivia", "POST", "/orgs", { name: "tara" })).status).toBe(409);
    expect((await api("olivia", "POST", "/orgs", { name: "ACME" })).status).toBe(409);
    expect((await api("olivia", "POST", "/orgs", { name: "bad name" })).status).toBe(400);
    await api("olivia", "POST", "/orgs", { name: "group" });
    await expect(createUser(srv.ctx.auth, srv.ctx.db, { username: "Group", email: "g@example.com", password: "password-g" })).rejects.toThrow(/taken/);
  });

  test("roles: owners manage; the last owner stays; members can leave", async () => {
    expect((await api("outsider", "PUT", "/orgs/acme/members/outsider", { role: "owner" })).status).toBe(403);
    expect((await api("olivia", "PUT", "/orgs/acme/members/tara", { role: "member" })).status).toBe(200);
    expect((await api("tara", "GET", "/orgs/acme/members")).status).toBe(200);
    expect((await api("olivia", "PUT", "/orgs/acme/members/olivia", { role: "member" })).status).toBe(409);
    expect((await api("olivia", "DELETE", "/orgs/acme/members/olivia")).status).toBe(409);
    expect((await api("tara", "DELETE", "/orgs/acme/members/olivia")).status).toBe(403);
    expect((await api("tara", "DELETE", "/orgs/acme/members/tara")).status).toBe(204);
    expect((await j(await api("tara", "GET", "/orgs"))).map((o: { name: string }) => o.name)).toEqual([]);
    // A second owner is admin on the org's repos.
    await api("olivia", "PUT", "/orgs/acme/members/sam", { role: "owner" });
    expect((await j(await api("sam", "GET", "/repos/acme/widgets"))).permission).toBe("admin");
    expect((await api("olivia", "PUT", "/orgs/acme/members/olivia", { role: "member" })).status).toBe(200);
  });

  test("a team can only be granted repos of its own org", async () => {
    await api("sam", "POST", "/orgs", { name: "other" });
    await api("sam", "POST", "/orgs/other/repos", { name: "hidden" });
    const t = await j(await api("sam", "POST", "/orgs/other/teams", { name: "t" }));
    expect((await api("sam", "PUT", `/teams/${t.id}/repos/acme/widgets`, { permission: "read" })).status).toBe(404);
    expect((await api("sam", "PUT", `/teams/${t.id}/repos/other/hidden`, { permission: "write" })).status).toBe(200);
  });

  test("pagination sets a Link header", async () => {
    for (const n of ["p1", "p2", "p3"]) await api("olivia", "POST", "/user/repos", { name: n });
    const page = await api("olivia", "GET", "/user/repos?per_page=2&page=2");
    expect(page.status).toBe(200);
    expect(page.headers.get("link")).toContain('rel="prev"');
    expect(page.headers.get("link")).toContain('rel="next"');
    expect((await j(page)).length).toBe(2);
  });

  test("deleting an org removes its teams, repos and directories", async () => {
    const dir = repoDir(srv.dataDir, getRepo(srv.ctx.db, "acme", "widgets")!);
    expect((await api("sam", "DELETE", "/orgs/acme")).status).toBe(204);
    expect(existsSync(dir)).toBe(false);
    expect((await api("sam", "GET", "/orgs/acme")).status).toBe(404);
    expect((await api("olivia", "GET", "/repos/acme/widgets")).status).toBe(404);
    expect(srv.ctx.db.query("SELECT COUNT(*) AS n FROM team WHERE organizationId NOT IN (SELECT id FROM organization)").get()).toEqual({ n: 0 });
  });
});
