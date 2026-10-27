import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ProjectDetail, ProjectItem } from "../src/services/projects.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};

function api(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(who: string, method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await api(who, method, path, body);
  expect(response.status).toBe(status);
  return response.json() as Promise<T>;
}

async function projectWithIssues(): Promise<{ project: ProjectDetail; draft: ProjectItem; publicItem: ProjectItem; privateItem: ProjectItem }> {
  const project = await json<ProjectDetail>("owner", "POST", "/orgs/planning/projects", { title: "Roadmap" }, 201);
  const draft = await json<ProjectItem>("writer", "POST", `/projects/${project.id}/items`, { type: "draft", title: "Visible idea", body: "Draft notes" }, 201);
  const publicItem = await json<ProjectItem>("writer", "POST", `/projects/${project.id}/items`, { type: "issue", owner: "owner", repo: "public-work", number: 1 }, 201);
  const privateItem = await json<ProjectItem>("owner", "POST", `/projects/${project.id}/items`, { type: "issue", owner: "owner", repo: "private-vault", number: 1 }, 201);
  return { project, draft, publicItem, privateItem };
}

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["owner", "writer", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: `password-${name}` });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "projects" }).token;
  }
  expect((await api("owner", "POST", "/orgs", { name: "planning" })).status).toBe(201);
  expect((await api("owner", "PUT", "/orgs/planning/members/writer", { role: "member" })).ok).toBe(true);
  expect((await api("owner", "POST", "/user/repos", { name: "private-vault" })).status).toBe(201);
  expect((await api("owner", "POST", "/user/repos", { name: "public-work", visibility: "public" })).status).toBe(201);
  expect((await api("owner", "POST", "/repos/owner/private-vault/issues", { title: "Confidential acquisition" })).status).toBe(201);
  expect((await api("owner", "POST", "/repos/owner/public-work/issues", { title: "Public task" })).status).toBe(201);
});

afterAll(async () => {
  await srv.cleanup();
});

describe("project option ownership", () => {
  for (const method of ["PATCH", "DELETE"]) {
    test(`${method} rejects another project's field and preserves its option and value`, async () => {
      const host = await json<ProjectDetail>("owner", "POST", "/orgs/planning/projects", { title: "Writable board" }, 201);
      const victim = await json<ProjectDetail>("outsider", "POST", "/user/projects", { title: "Private board" }, 201);
      const field = victim.fields[0]!;
      const option = field.options[0]!;
      const draft = await json<ProjectItem>("outsider", "POST", `/projects/${victim.id}/items`, { type: "draft", title: "Keep this" }, 201);
      await json<ProjectItem>("outsider", "PUT", `/projects/${victim.id}/items/${draft.id}/fields/${field.id}`, { option_id: option.id });

      const response = await api("writer", method, `/projects/${host.id}/fields/${field.id}/options/${option.id}`, method === "PATCH" ? { name: "Stolen", color: "123456" } : undefined);
      expect(response.status).toBe(404);
      const fresh = await json<ProjectDetail>("outsider", "GET", `/projects/${victim.id}`);
      expect(fresh.fields[0]!.options).toEqual(field.options);
      expect(fresh.items[0]!.values[field.id]).toEqual({ option_id: option.id });
      if (method === "PATCH") {
        await json("outsider", method, `/projects/${victim.id}/fields/${field.id}/options/${option.id}`, { name: "Updated" });
        const updated = await json<ProjectDetail>("outsider", "GET", `/projects/${victim.id}`);
        expect(updated.fields[0]!.options[0]!.name).toBe("Updated");
      } else {
        expect((await api("outsider", method, `/projects/${victim.id}/fields/${field.id}/options/${option.id}`)).status).toBe(204);
      }
    });
  }
});

describe("linked issue visibility", () => {
  test("project and item reads omit private issue cards for other organization members", async () => {
    const { project, draft, publicItem, privateItem } = await projectWithIssues();
    const visible = await json<ProjectDetail>("writer", "GET", `/projects/${project.id}`);
    expect(visible.items.map((item) => item.id)).toEqual([publicItem.id, draft.id]);
    const items = await json<ProjectItem[]>("writer", "GET", `/projects/${project.id}/items`);
    expect(items.map((item) => item.id)).toEqual([publicItem.id, draft.id]);
    expect(items[0]!.issue).toMatchObject({ repo: "owner/public-work", title: "Public task", number: 1, state: "open" });
    expect(items[1]).toMatchObject({ issue: null, title: "Visible idea", body: "Draft notes" });
    const authorized = await json<ProjectDetail>("owner", "GET", `/projects/${project.id}`);
    expect(authorized.items[0]).toMatchObject({ id: privateItem.id, issue: { repo: "owner/private-vault", title: "Confidential acquisition", number: 1, state: "open" } });
  });

  test("project write responses omit unreadable cards and normal item writes remain usable", async () => {
    const { project, draft, publicItem } = await projectWithIssues();
    for (const [method, path, body] of [
      ["PATCH", `/projects/${project.id}`, { title: "Revised roadmap" }],
      ["POST", `/projects/${project.id}/close`, undefined],
      ["POST", `/projects/${project.id}/reopen`, undefined],
    ] as const) {
      const response = await json<ProjectDetail>("writer", method, path, body);
      expect(response.items.map((item) => item.id)).toEqual([publicItem.id, draft.id]);
    }
    expect(await json<ProjectItem>("writer", "PATCH", `/projects/${project.id}/items/${draft.id}`, { title: "Edited idea", body: "Updated notes" })).toMatchObject({ issue: null, title: "Edited idea", body: "Updated notes" });
    const field = project.fields[0]!;
    expect(await json<ProjectItem>("writer", "PUT", `/projects/${project.id}/items/${publicItem.id}/fields/${field.id}`, { option_id: field.options[1]!.id })).toMatchObject({ id: publicItem.id, issue: { title: "Public task" }, values: { [field.id]: { option_id: field.options[1]!.id } } });
  });

  test("direct writes cannot return or change unreadable issue cards", async () => {
    const { project, privateItem } = await projectWithIssues();
    const field = project.fields[0]!;
    const patch = await api("writer", "PATCH", `/projects/${project.id}/items/${privateItem.id}`, { title: "Disguised draft", body: "Changed", archived: true });
    expect(patch.status).toBe(404);
    const value = await api("writer", "PUT", `/projects/${project.id}/items/${privateItem.id}/fields/${field.id}`, { option_id: field.options[1]!.id });
    expect(value.status).toBe(404);
    expect((await api("writer", "DELETE", `/projects/${project.id}/items/${privateItem.id}`)).status).toBe(404);
    const authorized = await json<ProjectDetail>("owner", "GET", `/projects/${project.id}`);
    expect(authorized.items.find((item) => item.id === privateItem.id)).toMatchObject({ archived: false, body: "", values: {}, issue: { title: "Confidential acquisition" } });
    expect(await json<ProjectItem>("owner", "PATCH", `/projects/${project.id}/items/${privateItem.id}`, { archived: true })).toMatchObject({ archived: true, issue: { title: "Confidential acquisition" } });
    expect(await json<ProjectItem>("owner", "PUT", `/projects/${project.id}/items/${privateItem.id}/fields/${field.id}`, { option_id: field.options[1]!.id })).toMatchObject({ values: { [field.id]: { option_id: field.options[1]!.id } }, issue: { repo: "owner/private-vault" } });
  });

  test("revoking repository access hides existing cards without turning them into drafts", async () => {
    const { project, draft, publicItem, privateItem } = await projectWithIssues();
    expect((await api("owner", "PUT", "/repos/owner/private-vault/collaborators/writer", { permission: "read" })).ok).toBe(true);
    const granted = await json<ProjectItem[]>("writer", "GET", `/projects/${project.id}/items`);
    expect(granted[0]).toMatchObject({ id: privateItem.id, issue: { title: "Confidential acquisition" } });
    expect((await api("owner", "DELETE", "/repos/owner/private-vault/collaborators/writer")).status).toBe(204);
    expect((await json<ProjectDetail>("writer", "GET", `/projects/${project.id}`)).items.map((item) => item.id)).toEqual([publicItem.id, draft.id]);
    expect((await json<ProjectItem[]>("writer", "GET", `/projects/${project.id}/items`)).map((item) => item.id)).toEqual([publicItem.id, draft.id]);
    expect((await api("writer", "PATCH", `/projects/${project.id}/items/${privateItem.id}`, { archived: true })).status).toBe(404);
    const patched = await json<ProjectDetail>("writer", "PATCH", `/projects/${project.id}`, { readme: "Still editable" });
    expect(patched.items.map((item) => item.id)).toEqual([publicItem.id, draft.id]);
    const authorized = await json<ProjectDetail>("owner", "GET", `/projects/${project.id}`);
    expect(authorized.items[0]).toMatchObject({ id: privateItem.id, archived: false, issue: { repo: "owner/private-vault", title: "Confidential acquisition" } });
  });
});

test("closed projects remain editable and preserve the first close time until reopened", async () => {
  const project = await json<ProjectDetail>("owner", "POST", "/orgs/planning/projects", { title: "Closed roadmap" }, 201);
  const first = await json<ProjectDetail>("writer", "POST", `/projects/${project.id}/close`);
  expect(first.closed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  const edited = await json<ProjectDetail>("writer", "PATCH", `/projects/${project.id}`, { title: "Edited while closed", readme: "Retained" });
  expect(edited).toMatchObject({ state: "closed", title: "Edited while closed", readme: "Retained", closed_at: first.closed_at });
  const again = await json<ProjectDetail>("writer", "POST", `/projects/${project.id}/close`);
  expect(again.closed_at).toBe(first.closed_at);
  const patched = await json<ProjectDetail>("writer", "PATCH", `/projects/${project.id}`, { state: "closed", short_description: "Still closed" });
  expect(patched.closed_at).toBe(first.closed_at);
  const reopened = await json<ProjectDetail>("writer", "POST", `/projects/${project.id}/reopen`);
  expect(reopened).toMatchObject({ state: "open", closed_at: null, title: "Edited while closed", readme: "Retained" });
  const reclosed = await json<ProjectDetail>("writer", "PATCH", `/projects/${project.id}`, { state: "closed" });
  expect(reclosed).toMatchObject({ state: "closed" });
  expect(reclosed.closed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});
