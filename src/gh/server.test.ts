import { describe, expect, test } from "bun:test";
import { GhClient } from "./client.ts";
import { createGhApp, startGhServer } from "./server.ts";

/** Routes a fake api.github.com: `${method} ${path}` -> payload, or {status, body} for errors. */
function buildApp(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fetcher = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    calls.push(`${key}${url.search}`);
    const hit = routes[key];
    if (hit === undefined) return Response.json({ message: `no route for ${key}` }, { status: 404 });
    if (hit && typeof hit === "object" && "status" in hit && "body" in hit) return Response.json(hit.body, { status: hit.status as number });
    return Response.json(hit);
  };
  return { app: createGhApp({ client: new GhClient("t", "http://gh.test", fetcher) }), calls };
}

const REPO = { id: 1, name: "hello", full_name: "acme/hello", private: false, visibility: "public", default_branch: "main", created_at: "2024-01-01T00:00:00Z", owner: { login: "acme", type: "Organization" }, permissions: { admin: false, push: true } };
const HEAD_COMMIT = { sha: "c1", commit: { message: "x", tree: { sha: "t1" }, author: null, committer: { name: "A", email: "", date: "" } }, parents: [] };
const REFS = { "GET /repos/acme/hello/branches": [{ name: "main", commit: { sha: "c1" } }], "GET /repos/acme/hello/tags": [] };

describe("gh mode app", () => {
  test("GET /api/v1/user maps the GitHub user", async () => {
    const { app } = buildApp({ "GET /user": { id: 9, login: "tim", created_at: "2020-01-01T00:00:00Z" } });
    const res = await app.request("/api/v1/user");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "9", username: "tim", is_admin: false });
  });

  test("GET /user/repos lists mapped repos", async () => {
    const { app } = buildApp({ "GET /user/repos": [REPO] });
    const res = await app.request("/api/v1/user/repos");
    expect(res.status).toBe(200);
    const repos = (await res.json()) as { full_name: string; permission: string }[];
    expect(repos[0]!.full_name).toBe("acme/hello");
    expect(repos[0]!.permission).toBe("write");
  });

  test("GET /repos/:o/:r/issues filters out pull requests", async () => {
    const { app } = buildApp({
      "GET /repos/acme/hello/issues": [
        { number: 1, title: "Bug", state: "open", user: { id: 1, login: "a" }, labels: [], assignees: [], comments: 0, created_at: "", updated_at: "" },
        { number: 2, title: "PR", state: "open", user: { id: 1, login: "a" }, labels: [], assignees: [], comments: 0, created_at: "", updated_at: "", pull_request: { url: "x" } },
      ],
    });
    const res = await app.request("/api/v1/repos/acme/hello/issues");
    const issues = (await res.json()) as { number: number }[];
    expect(issues.map((i) => i.number)).toEqual([1]);
  });

  test("GET /repos/:o/:r/tree/main serves a directory listing", async () => {
    const { app } = buildApp({
      ...REFS,
      "GET /repos/acme/hello/commits": [HEAD_COMMIT],
      "GET /repos/acme/hello/contents": [
        { name: "src", path: "src", type: "dir", sha: "s1" },
        { name: "a.ts", path: "a.ts", type: "file", sha: "s2", size: 10 },
      ],
    });
    const res = await app.request("/api/v1/repos/acme/hello/tree/main");
    expect(res.status).toBe(200);
    const tree = (await res.json()) as { ref: string; commit: string; type: string; entries: { type: string; mode: string }[] };
    expect(tree).toMatchObject({ ref: "main", commit: "c1", type: "tree" });
    expect(tree.entries.map((e) => e.type)).toEqual(["tree", "blob"]);
    expect(tree.entries[0]!.mode).toBe("040000");
  });

  test("a refs-with-slashes path splits on the longest branch name", async () => {
    const { app } = buildApp({
      "GET /repos/acme/hello/branches": [
        { name: "feature/x", commit: { sha: "c2" } },
        { name: "main", commit: { sha: "c1" } },
      ],
      "GET /repos/acme/hello/tags": [],
      "GET /repos/acme/hello/commits": [{ ...HEAD_COMMIT, sha: "c2" }],
      "GET /repos/acme/hello/contents/src": { name: "a.ts", path: "src/a.ts", type: "file", sha: "s", size: 3 },
    });
    const res = await app.request("/api/v1/repos/acme/hello/tree/feature/x/src");
    const tree = (await res.json()) as { ref: string; path: string; entry?: { path: string } };
    expect(tree).toMatchObject({ ref: "feature/x", path: "src" });
    expect(tree.entry!.path).toBe("src/a.ts");
  });

  test("POST /pulls/:n/merge proxies the merge and maps the result", async () => {
    const { app, calls } = buildApp({
      "PUT /repos/acme/hello/pulls/3/merge": { merged: true, sha: "m1", message: "Pull request successfully merged" },
    });
    const res = await app.request("/api/v1/repos/acme/hello/pulls/3/merge", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ merge_method: "squash" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ merged: true, sha: "m1", method: "squash" });
    expect(calls).toContain("PUT /repos/acme/hello/pulls/3/merge");
  });

  test("GitHub errors come back in buhtig's error shape", async () => {
    const { app } = buildApp({ "GET /repos/acme/nope": { status: 404, body: { message: "Not Found" } } });
    const res = await app.request("/api/v1/repos/acme/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not Found" } });
  });

  test("unsupported routes are a buhtig-shaped 404", async () => {
    const { app } = buildApp({});
    const res = await app.request("/api/v1/admin/users");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  test("there is no sign-in: get-session answers null", async () => {
    const { app } = buildApp({});
    const res = await app.request("/api/auth/get-session");
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  test("raw files keep the local server's content-type rules (svg as text, nosniff, sandbox)", async () => {
    const fetcher = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input.includes("/contents/logo.svg")) return new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml" } });
      const url = new URL(input);
      if (url.pathname === "/repos/acme/hello/branches") return Response.json([{ name: "main", commit: { sha: "c1" } }]);
      if (url.pathname === "/repos/acme/hello/tags") return Response.json([]);
      if (url.pathname === "/repos/acme/hello/commits") return Response.json([HEAD_COMMIT]);
      return Response.json({ message: "no route" }, { status: 404 });
    };
    const app = createGhApp({ client: new GhClient("t", "http://gh.test", fetcher) });
    const res = await app.request("/api/v1/repos/acme/hello/raw/main/logo.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
  });
});

describe("startGhServer bind guard", () => {
  const fetcher = async () => Response.json({ login: "x" });
  const opts = { token: "t", port: 0, api: "http://gh.test", fetcher } as const;

  test("refuses a non-loopback bind without the override, before touching the token", async () => {
    delete Bun.env.BUHTIG_UNSAFE_GH_REMOTE;
    await expect(startGhServer({ ...opts, host: "0.0.0.0" })).rejects.toThrow(/unauthenticated proxy/);
  });

  test("the override allows it", async () => {
    Bun.env.BUHTIG_UNSAFE_GH_REMOTE = "1";
    const server = await startGhServer({ ...opts, host: "0.0.0.0" });
    expect(server.url).toContain("127.0.0.1");
    await server.stop();
    delete Bun.env.BUHTIG_UNSAFE_GH_REMOTE;
  });
});
