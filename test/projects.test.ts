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
  for (const name of ["olivia", "wes", "rita", "nina"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  // acme org: olivia owner, wes member. rita only reads acme/widgets; nina is an outsider with her own repo.
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "PUT", "/orgs/acme/members/wes", { role: "member" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/rita", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("nina", "POST", "/user/repos", { name: "mine" });
  await api("wes", "POST", "/repos/acme/widgets/issues", { title: "crash" });
});
afterAll(async () => {
  await srv.cleanup();
});

describe("project lifecycle", () => {
  test("created with GitHub's defaults: Status field, Todo/In Progress/Done, Board and Table views", async () => {
    const res = await api("olivia", "POST", "/orgs/acme/projects", { title: "Roadmap", short_description: "2026" });
    expect(res.status).toBe(201);
    const p = await j(res);
    expect(p).toMatchObject({ id: 1, owner: "acme", owner_type: "org", title: "Roadmap", short_description: "2026", state: "open", repo: null });
    const status = p.fields[0];
    expect(status).toMatchObject({ name: "Status", type: "status" });
    expect(status.options.map((o: { name: string }) => o.name)).toEqual(["Todo", "In Progress", "Done"]);
    expect(p.views.map((v: { name: string; layout: string }) => [v.name, v.layout])).toEqual([["Board", "board"], ["Table", "table"]]);
    expect(p.views[0].group_by).toBe(status.id);
  });

  test("visibility: org members see it, an outsider gets 404; repo and user projects list by owner", async () => {
    expect((await api("wes", "GET", "/orgs/acme/projects")).status).toBe(200);
    expect((await api("nina", "GET", "/orgs/acme/projects")).status).toBe(403);
    expect((await api("nina", "GET", "/projects/1")).status).toBe(404);

    const repoProject = await j(await api("rita", "POST", "/repos/acme/widgets/projects", { title: "Widgets board" }));
    expect(repoProject).toMatchObject({ owner_type: "repo", repo: "acme/widgets" });
    const userProject = await j(await api("nina", "POST", "/user/projects", { title: "Personal" }));
    expect(userProject).toMatchObject({ owner_type: "user", owner: "nina" });

    expect((await j(await api("olivia", "GET", "/repos/acme/widgets/projects"))).length).toBe(1);
    expect((await j(await api("nina", "GET", "/user/projects"))).map((p: { title: string }) => p.title)).toEqual(["Personal"]);
    // A repo reader who is not an org member still sees the repo project.
    expect(await j(await api("rita", "GET", "/projects/2"))).toMatchObject({ title: "Widgets board" });
  });

  test("close, reopen, patch and delete", async () => {
    expect(await j(await api("wes", "POST", "/projects/1/close"))).toMatchObject({ state: "closed" });
    expect(await j(await api("wes", "POST", "/projects/1/reopen"))).toMatchObject({ state: "open" });
    // Rita is a repo writer on widgets but not an org member: project 1 is invisible to her.
    expect((await api("rita", "PATCH", "/projects/1", { title: "no" })).status).toBe(404);
    expect(await j(await api("olivia", "PATCH", "/projects/1", { title: "Roadmap 2026" }))).toMatchObject({ title: "Roadmap 2026" });
    // Wes is a member (write) but not an owner: delete needs admin.
    expect((await api("wes", "DELETE", "/projects/1")).status).toBe(403);
    const temp = await j(await api("nina", "POST", "/user/projects", { title: "tmp" }));
    expect((await api("nina", "DELETE", `/projects/${temp.id}`)).status).toBe(204);
  });
});

describe("fields, options, views", () => {
  test("custom fields of each type, options on select fields, views", async () => {
    const priority = await j(await api("olivia", "POST", "/projects/1/fields", { name: "Priority", type: "single_select" }));
    expect(priority).toMatchObject({ name: "Priority", type: "single_select", options: [] });
    const points = await j(await api("olivia", "POST", "/projects/1/fields", { name: "Points", type: "number" }));
    const due = await j(await api("olivia", "POST", "/projects/1/fields", { name: "Target date", type: "date" }));
    const owner = await j(await api("olivia", "POST", "/projects/1/fields", { name: "Owner", type: "text" }));

    const high = await j(await api("olivia", "POST", `/projects/1/fields/${priority.id}/options`, { name: "High", color: "#d73a4a" }));
    expect(high).toMatchObject({ name: "High", color: "d73a4a" });
    expect((await api("olivia", "POST", "/projects/1/fields", { name: "Priority", type: "text" })).status).toBe(409);
    // Only select-like fields have options.
    expect((await api("olivia", "POST", `/projects/1/fields/${points.id}/options`, { name: "x" })).status).toBe(400);

    await api("olivia", "PATCH", `/projects/1/fields/${priority.id}`, { name: "Prio" });
    await api("olivia", "PATCH", `/projects/1/fields/${priority.id}/options/${high.id}`, { name: "P1" });
    let p = await j(await api("olivia", "GET", "/projects/1"));
    const prio = p.fields.find((f: { name: string }) => f.name === "Prio");
    expect(prio.options.map((o: { name: string }) => o.name)).toEqual(["P1"]);

    const sprint = await j(await api("olivia", "POST", "/projects/1/views", { name: "By prio", layout: "board", group_by: priority.id }));
    expect(sprint).toMatchObject({ name: "By prio", layout: "board", group_by: priority.id });
    await api("olivia", "PATCH", `/projects/1/views/${sprint.id}`, { visible_fields: [points.id, due.id, owner.id] });
    p = await j(await api("olivia", "GET", "/projects/1"));
    const view = p.views.find((v: { name: string }) => v.name === "By prio");
    expect(view.visible_fields).toEqual([points.id, due.id, owner.id]);
    expect((await api("olivia", "DELETE", `/projects/1/views/${sprint.id}`)).status).toBe(204);
  });
});

describe("items and field values", () => {
  test("draft items, issue items (only from readable repos), and kanban moves", async () => {
    const draft = await j(await api("wes", "POST", "/projects/1/items", { type: "draft", title: "Idea", body: "maybe later" }));
    expect(draft).toMatchObject({ issue: null, title: "Idea", body: "maybe later", archived: false });

    const item = await j(await api("wes", "POST", "/projects/1/items", { type: "issue", owner: "acme", repo: "widgets", number: 1 }));
    expect(item).toMatchObject({ issue: { repo: "acme/widgets", number: 1, title: "crash", state: "open" } });
    // The same issue twice is a conflict.
    expect((await api("wes", "POST", "/projects/1/items", { type: "issue", owner: "acme", repo: "widgets", number: 1 })).status).toBe(409);
    // Wes cannot read nina's private repo.
    expect((await api("wes", "POST", "/projects/1/items", { type: "issue", owner: "nina", repo: "mine", number: 1 })).status).toBe(403);

    const p = await j(await api("olivia", "GET", "/projects/1"));
    const status = p.fields.find((f: { type: string }) => f.type === "status");
    const inProgress = status.options.find((o: { name: string }) => o.name === "In Progress");
    const points = p.fields.find((f: { name: string }) => f.name === "Points");

    // Drag to "In Progress".
    const moved = await j(await api("wes", "PUT", `/projects/1/items/${item.id}/fields/${status.id}`, { option_id: inProgress.id }));
    expect(moved.values[status.id]).toEqual({ option_id: inProgress.id });
    // A number field and a bad date.
    expect(await j(await api("wes", "PUT", `/projects/1/items/${item.id}/fields/${points.id}`, { number: 3 }))).toBeTruthy();
    expect((await api("wes", "PUT", `/projects/1/items/${item.id}/fields/${points.id}`, { text: "3" })).status).toBe(400);

    // Archive, then remove the draft.
    expect(await j(await api("wes", "PATCH", `/projects/1/items/${draft.id}`, { archived: true }))).toMatchObject({ archived: true });
    expect((await api("wes", "DELETE", `/projects/1/items/${draft.id}`)).status).toBe(204);
  });
});
