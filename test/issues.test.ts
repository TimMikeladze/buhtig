import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { events, type DomainEvent } from "../src/services/events.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
const seen: DomainEvent[] = [];
let unsubscribe: () => void;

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
  unsubscribe = events.subscribe((e) => void seen.push(e));
  for (const name of ["olivia", "wes", "rita", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  // olivia owns acme/widgets (private) and other/pub (public); wes writes, rita reads acme/widgets.
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "gadgets" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/wes", { permission: "write" });
  await api("olivia", "PUT", "/repos/acme/widgets/collaborators/rita", { permission: "read" });
  await api("olivia", "POST", "/user/repos", { name: "pub", visibility: "public" });
});
afterAll(async () => {
  unsubscribe();
  await srv.cleanup();
});

describe("numbering", () => {
  test("numbers increment per repo and start at 1 in every repo", async () => {
    const a = await j(await api("rita", "POST", "/repos/acme/widgets/issues", { title: "first" }));
    const b = await j(await api("wes", "POST", "/repos/acme/widgets/issues", { title: "second" }));
    const other = await j(await api("olivia", "POST", "/repos/acme/gadgets/issues", { title: "elsewhere" }));
    expect([a.number, b.number, other.number]).toEqual([1, 2, 1]);
    expect(a).toMatchObject({ title: "first", state: "open", user: { username: "rita" }, labels: [], assignees: [], comments: 0, kind: "issue" });
  });

  test("a number taken by another kind (a pull request) is skipped by issues", async () => {
    const { nextNumber } = await import("../src/services/issues.ts");
    const repoId = (srv.ctx.db.query("SELECT r.id FROM repos r WHERE r.name = 'gadgets'").get() as { id: number }).id;
    expect(nextNumber(srv.ctx.db, repoId)).toBe(2);
    const next = await j(await api("olivia", "POST", "/repos/acme/gadgets/issues", { title: "after" }));
    expect(next.number).toBe(3);
  });
});

describe("labels, assignees, comments", () => {
  test("writers create labels; readers cannot", async () => {
    const res = await api("wes", "POST", "/repos/acme/widgets/labels", { name: "bug", color: "#D73A4A", description: "Broken" });
    expect(res.status).toBe(201);
    expect(await j(res)).toMatchObject({ name: "bug", color: "d73a4a", description: "Broken" });
    expect((await api("wes", "POST", "/repos/acme/widgets/labels", { name: "BUG" })).status).toBe(409);
    expect((await api("wes", "POST", "/repos/acme/widgets/labels", { name: "bad", color: "red" })).status).toBe(400);
    expect((await api("rita", "POST", "/repos/acme/widgets/labels", { name: "nope" })).status).toBe(403);
    await api("wes", "POST", "/repos/acme/widgets/labels", { name: "docs" });
    const list = await j(await api("rita", "GET", "/repos/acme/widgets/labels"));
    expect(list.map((l: { name: string }) => l.name)).toEqual(["bug", "docs"]);
  });

  test("create with labels and assignees, then filter", async () => {
    const created = await api("wes", "POST", "/repos/acme/widgets/issues", { title: "crash", body: "boom", labels: ["bug"], assignees: ["rita", "wes"] });
    expect(created.status).toBe(201);
    const issue = await j(created);
    expect(issue.number).toBe(3);
    expect(issue.labels.map((l: { name: string }) => l.name)).toEqual(["bug"]);
    expect(issue.assignees.map((u: { username: string }) => u.username)).toEqual(["rita", "wes"]);

    const titles = async (qs: string) => (await j(await api("rita", "GET", `/repos/acme/widgets/issues${qs}`))).map((i: { title: string }) => i.title);
    expect(await titles("?labels=bug")).toEqual(["crash"]);
    expect(await titles("?assignee=rita")).toEqual(["crash"]);
    expect(await titles("?assignee=none")).toEqual(["second", "first"]);
    expect(await titles("?creator=rita")).toEqual(["first"]);
    expect(await titles("?sort=created&direction=asc")).toEqual(["first", "second", "crash"]);
    expect(await titles("?state=closed")).toEqual([]);
  });

  test("a reader cannot set labels or assignees, and assignees need read access", async () => {
    expect((await api("rita", "POST", "/repos/acme/widgets/issues", { title: "x", labels: ["bug"] })).status).toBe(403);
    expect((await api("rita", "POST", "/repos/acme/widgets/issues/1/labels", { labels: ["bug"] })).status).toBe(403);
    expect((await api("rita", "POST", "/repos/acme/widgets/issues/1/assignees", { assignees: ["rita"] })).status).toBe(403);
    const res = await api("wes", "POST", "/repos/acme/widgets/issues/1/assignees", { assignees: ["outsider"] });
    expect(res.status).toBe(400);
    expect((await j(res)).error.message).toContain("read access");
    expect((await api("wes", "POST", "/repos/acme/widgets/issues/1/assignees", { assignees: ["ghost"] })).status).toBe(400);
  });

  test("add and remove labels and assignees", async () => {
    const labels = await j(await api("wes", "POST", "/repos/acme/widgets/issues/1/labels", { labels: ["bug", "docs"] }));
    expect(labels.map((l: { name: string }) => l.name)).toEqual(["bug", "docs"]);
    const after = await j(await api("wes", "DELETE", "/repos/acme/widgets/issues/1/labels/bug"));
    expect(after.map((l: { name: string }) => l.name)).toEqual(["docs"]);
    expect((await api("wes", "POST", "/repos/acme/widgets/issues/1/labels", { labels: ["nonesuch"] })).status).toBe(404);

    const assigned = await j(await api("wes", "POST", "/repos/acme/widgets/issues/1/assignees", { assignees: ["rita"] }));
    expect(assigned.assignees).toHaveLength(1);
    const cleared = await j(await api("wes", "DELETE", "/repos/acme/widgets/issues/1/assignees", { assignees: ["rita"] }));
    expect(cleared.assignees).toHaveLength(0);
    const replaced = await j(await api("wes", "PUT", "/repos/acme/widgets/issues/1/labels", { labels: ["bug"] }));
    expect(replaced.map((l: { name: string }) => l.name)).toEqual(["bug"]);
  });

  test("renaming and deleting a label", async () => {
    const renamed = await api("wes", "PATCH", "/repos/acme/widgets/labels/docs", { name: "documentation", color: "0075ca" });
    expect(await j(renamed)).toMatchObject({ name: "documentation", color: "0075ca" });
    expect((await api("rita", "DELETE", "/repos/acme/widgets/labels/documentation")).status).toBe(403);
    expect((await api("wes", "DELETE", "/repos/acme/widgets/labels/documentation")).status).toBe(204);
    expect((await api("wes", "GET", "/repos/acme/widgets/labels/documentation")).status).toBe(404);
  });

  test("readers comment; comment edit and delete are for the author or a writer", async () => {
    const created = await api("rita", "POST", "/repos/acme/widgets/issues/1/comments", { body: "me too" });
    expect(created.status).toBe(201);
    const comment = await j(created);
    expect(comment).toMatchObject({ body: "me too", user: { username: "rita" }, issue_number: 1 });
    expect((await j(await api("rita", "GET", "/repos/acme/widgets/issues/1"))).comments).toBe(1);

    expect((await api("rita", "PATCH", `/repos/acme/widgets/issues/1/comments/${comment.id}`, { body: "me three" })).status).toBe(200);
    const other = await j(await api("wes", "POST", "/repos/acme/widgets/issues/1/comments", { body: "noted" }));
    expect((await api("rita", "PATCH", `/repos/acme/widgets/issues/1/comments/${other.id}`, { body: "hijack" })).status).toBe(403);
    expect((await api("rita", "DELETE", `/repos/acme/widgets/issues/1/comments/${other.id}`)).status).toBe(403);
    expect((await api("wes", "PATCH", `/repos/acme/widgets/issues/1/comments/${comment.id}`, { body: "moderated" })).status).toBe(200);
    expect((await api("wes", "DELETE", `/repos/acme/widgets/issues/1/comments/${comment.id}`)).status).toBe(204);
    expect((await api("wes", "GET", `/repos/acme/widgets/issues/1/comments/${comment.id}`)).status).toBe(404);
    expect((await api("rita", "POST", "/repos/acme/widgets/issues/1/comments", { body: "  " })).status).toBe(400);
    const list = await j(await api("rita", "GET", "/repos/acme/widgets/issues/1/comments"));
    expect(list.map((x: { body: string }) => x.body)).toEqual(["noted"]);
  });

  test("a comment id from another issue is 404", async () => {
    const c2 = await j(await api("wes", "POST", "/repos/acme/widgets/issues/2/comments", { body: "on two" }));
    expect((await api("wes", "GET", `/repos/acme/widgets/issues/1/comments/${c2.id}`)).status).toBe(404);
  });
});

describe("edit, close, reopen", () => {
  test("the author edits and closes their own issue; a stranger reader cannot", async () => {
    const edited = await api("rita", "PATCH", "/repos/acme/widgets/issues/1", { title: "first!", body: "details" });
    expect(await j(edited)).toMatchObject({ title: "first!", body: "details" });
    expect((await api("rita", "PATCH", "/repos/acme/widgets/issues/2", { title: "mine now" })).status).toBe(403);
    expect((await api("rita", "PATCH", "/repos/acme/widgets/issues/1", { labels: ["bug"] })).status).toBe(403);

    const closed = await j(await api("rita", "POST", "/repos/acme/widgets/issues/1/close"));
    expect(closed.state).toBe("closed");
    expect(closed.closed_at).not.toBeNull();
    expect((await j(await api("rita", "GET", "/repos/acme/widgets/issues?state=closed"))).map((i: { number: number }) => i.number)).toEqual([1]);
    const reopened = await j(await api("wes", "PATCH", "/repos/acme/widgets/issues/1", { state: "open" }));
    expect(reopened).toMatchObject({ state: "open", closed_at: null });
    expect((await api("wes", "PATCH", "/repos/acme/widgets/issues/1", { title: "" })).status).toBe(400);
  });

  test("pagination sets a Link header", async () => {
    const res = await api("rita", "GET", "/repos/acme/widgets/issues?per_page=1");
    expect((await j(res)).length).toBe(1);
    expect(res.headers.get("link")).toContain('rel="next"');
  });
});

describe("permissions and 404", () => {
  test("an unreadable private repo is 404 for everything, for outsiders and anonymous alike", async () => {
    for (const who of ["outsider", null]) {
      for (const [method, path, body] of [
        ["GET", "/repos/acme/widgets/issues"],
        ["POST", "/repos/acme/widgets/issues", { title: "sneaky" }],
        ["GET", "/repos/acme/widgets/issues/1"],
        ["PATCH", "/repos/acme/widgets/issues/1", { title: "x" }],
        ["GET", "/repos/acme/widgets/issues/1/comments"],
        ["POST", "/repos/acme/widgets/issues/1/comments", { body: "x" }],
        ["GET", "/repos/acme/widgets/labels"],
        ["POST", "/repos/acme/widgets/labels", { name: "x" }],
      ] as [string, string, unknown?][]) {
        expect([who, method, path, (await api(who, method, path, body)).status]).toEqual([who, method, path, 404]);
      }
    }
  });

  test("a missing issue is 404 and a bad number is 404", async () => {
    expect((await api("wes", "GET", "/repos/acme/widgets/issues/999")).status).toBe(404);
    expect((await api("wes", "GET", "/repos/acme/widgets/issues/abc")).status).toBe(404);
  });

  test("anonymous can read a public repo but writing needs a token", async () => {
    expect((await api(null, "GET", "/repos/olivia/pub/issues")).status).toBe(200);
    expect((await api(null, "POST", "/repos/olivia/pub/issues", { title: "anon" })).status).toBe(401);
    // Any signed-in user reads a public repo, so they can open an issue and comment, but not triage.
    const issue = await j(await api("outsider", "POST", "/repos/olivia/pub/issues", { title: "from outside" }));
    expect(issue.number).toBe(1);
    expect((await api("outsider", "POST", "/repos/olivia/pub/issues/1/comments", { body: "hi" })).status).toBe(201);
    expect((await api("outsider", "POST", "/repos/olivia/pub/labels", { name: "x" })).status).toBe(403);
    expect((await api("outsider", "POST", "/repos/olivia/pub/issues/1/assignees", { assignees: ["olivia"] })).status).toBe(403);
    expect((await api("olivia", "POST", "/repos/olivia/pub/issues/1/assignees", { assignees: ["outsider"] })).status).toBe(201);
  });
});

describe("events", () => {
  test("issue and comment changes are emitted on the bus", async () => {
    seen.length = 0;
    const issue = await j(await api("wes", "POST", "/repos/acme/gadgets/issues", { title: "evented" }));
    // gadgets: wes has no access, so olivia acts.
    expect(issue.error).toBeDefined();
    const mine = await j(await api("olivia", "POST", "/repos/acme/gadgets/issues", { title: "evented" }));
    await api("olivia", "POST", "/repos/acme/gadgets/labels", { name: "bug" });
    await api("olivia", "POST", `/repos/acme/gadgets/issues/${mine.number}/labels`, { labels: ["bug"] });
    await api("olivia", "POST", `/repos/acme/gadgets/issues/${mine.number}/comments`, { body: "hello" });
    await api("olivia", "POST", `/repos/acme/gadgets/issues/${mine.number}/close`);
    const summary = seen.map((e) => `${e.type}:${e.action}`);
    expect(summary).toEqual(["issues:opened", "issues:labeled", "issue_comment:created", "issues:closed"]);
    expect(seen[0]).toMatchObject({ repo: { name: "gadgets", owner: "acme" }, sender: { username: "olivia" } });
    expect((seen[2] as DomainEvent).payload).toMatchObject({ comment: { body: "hello" }, issue: { number: mine.number } });
  });

  test("a throwing handler does not break the request", async () => {
    const off = events.subscribe(() => {
      throw new Error("boom");
    });
    const original = console.error;
    console.error = () => {};
    try {
      const res = await api("olivia", "POST", "/repos/acme/gadgets/issues", { title: "still works" });
      expect(res.status).toBe(201);
    } finally {
      console.error = original;
      off();
    }
  });
});
