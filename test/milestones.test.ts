import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};

async function api(who: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => r.json();

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "wes", "rita"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/rita", { permission: "read" });
  await api("wes", "POST", "/repos/acme/widgets/issues", { title: "one" });
  await api("wes", "POST", "/repos/acme/widgets/issues", { title: "two" });
});
afterAll(async () => {
  await srv.cleanup();
});

describe("milestone crud", () => {
  test("a writer creates, lists and patches milestones; a reader cannot create", async () => {
    expect((await api("rita", "POST", "/repos/acme/widgets/milestones", { title: "v1.0" })).status).toBe(403);
    const created = await api("wes", "POST", "/repos/acme/widgets/milestones", { title: "v1.0", description: "first", due_on: "2026-12-01" });
    expect(created.status).toBe(201);
    expect(await j(created)).toMatchObject({ number: 1, title: "v1.0", state: "open", open_issues: 0, closed_issues: 0, due_on: "2026-12-01", creator: "wes" });
    expect((await api("wes", "POST", "/repos/acme/widgets/milestones", { title: "v1.1" })).status).toBe(201);
    expect((await api("wes", "POST", "/repos/acme/widgets/milestones", { title: "bad", due_on: "soon" })).status).toBe(400);

    // Anonymous cannot see a private repo's milestones at all.
    expect((await api(null, "GET", "/repos/acme/widgets/milestones")).status).toBe(404);
    const visible = await j(await api("rita", "GET", "/repos/acme/widgets/milestones"));
    expect(visible.map((m: { title: string }) => m.title)).toEqual(["v1.0", "v1.1"]);

    expect(await j(await api("rita", "GET", "/repos/acme/widgets/milestones/1"))).toMatchObject({ title: "v1.0" });
    const patched = await j(await api("wes", "PATCH", "/repos/acme/widgets/milestones/1", { description: "updated" }));
    expect(patched.description).toBe("updated");
    expect((await api("rita", "GET", "/repos/acme/widgets/milestones/99")).status).toBe(404);
  });

  test("issues are milestoned and demilestoned, with counts and filters", async () => {
    const set = await api("wes", "PATCH", "/repos/acme/widgets/issues/1", { milestone: 1 });
    expect(await j(set)).toMatchObject({ number: 1, milestone: { number: 1, title: "v1.0" } });
    await api("wes", "PATCH", "/repos/acme/widgets/issues/2", { milestone: 1 });
    await api("wes", "PATCH", "/repos/acme/widgets/issues/2", { state: "closed" });

    const m = await j(await api("rita", "GET", "/repos/acme/widgets/milestones/1"));
    expect(m).toMatchObject({ open_issues: 1, closed_issues: 1 });

    const titles = async (qs: string) => (await j(await api("rita", "GET", `/repos/acme/widgets/issues${qs}`))).map((i: { title: string }) => i.title);
    expect(await titles("?milestone=1")).toEqual(["one"]);
    expect(await titles("?milestone=none")).toEqual([]);
    expect((await api("rita", "GET", "/repos/acme/widgets/issues?milestone=*")).status).toBe(200);

    // Setting a milestone is triage: a reader can't.
    expect((await api("rita", "PATCH", "/repos/acme/widgets/issues/1", { milestone: null })).status).toBe(403);
    const cleared = await j(await api("wes", "PATCH", "/repos/acme/widgets/issues/1", { milestone: null }));
    expect(cleared.milestone).toBeNull();

    // An unknown milestone is a 404.
    expect((await api("wes", "PATCH", "/repos/acme/widgets/issues/1", { milestone: 42 })).status).toBe(404);
  });

  test("create with a milestone, close, delete", async () => {
    const created = await j(await api("wes", "POST", "/repos/acme/widgets/issues", { title: "three", milestone: 2 }));
    expect(created.milestone).toMatchObject({ number: 2 });

    const closed = await j(await api("wes", "PATCH", "/repos/acme/widgets/milestones/2", { state: "closed" }));
    expect(closed).toMatchObject({ state: "closed", closed_at: expect.any(String) });
    expect((await j(await api("rita", "GET", "/repos/acme/widgets/milestones"))).length).toBe(1);
    expect((await j(await api("rita", "GET", "/repos/acme/widgets/milestones?state=closed"))).map((m: { title: string }) => m.title)).toEqual(["v1.1"]);

    // Deleting a milestone leaves its issues milestone-free.
    expect((await api("wes", "DELETE", "/repos/acme/widgets/milestones/2")).status).toBe(204);
    expect(await j(await api("rita", "GET", "/repos/acme/widgets/issues/3"))).toMatchObject({ milestone: null });
  });
});
