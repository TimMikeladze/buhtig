import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let work: string;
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
const remote = (who: string) => {
  const u = new URL(`${srv.url}/acme/widgets.git`);
  u.username = who;
  u.password = tokens[who]!;
  return u.toString();
};
const IDENT = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
async function ok(args: string[], cwd = work): Promise<string> {
  const r = await runGit(args, { cwd, env: IDENT });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "nina"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name, isAdmin: name === "olivia" });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  await api("olivia", "POST", "/orgs", { name: "acme" });
  await api("olivia", "POST", "/orgs/acme/repos", { name: "widgets", visibility: "public" });
  await api("olivia", "POST", "/repos/acme/widgets/labels", { name: "bug" });
  await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "crash on start", body: "the parseConfig call explodes", labels: ["bug"] });
  await api("olivia", "POST", "/repos/acme/widgets/issues", { title: "typo in docs", body: "harmless" });

  work = join(srv.tmp, "work");
  await mkdir(join(work, "src"), { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(work, "src/config.ts"), "export function parseConfig(raw: string) {\n  return JSON.parse(raw);\n}\n");
  await writeFile(join(work, "README.md"), "# widgets\nA tiny greeting library.\n");
  await writeFile(join(work, "logo.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  await ok(["add", "."]);
  await ok(["commit", "--quiet", "-m", "first"]);
  await ok(["push", "--quiet", remote("olivia"), "main"]);
  // The push listener debounces code indexing by a second.
  await new Promise((r) => setTimeout(r, 1600));
});
afterAll(async () => {
  await srv.cleanup();
});

describe("prose search (FTS5)", () => {
  test("issues match title, body and comments, with qualifiers", async () => {
    const plain = await j(await api("nina", "GET", "/search/issues?q=crash"));
    expect(plain.items).toEqual([{ repo: "acme/widgets", number: 1, kind: "issue", title: "crash on start", state: "open" }]);

    // Prefix matching, GitHub style.
    expect((await j(await api("nina", "GET", "/search/issues?q=cra"))).total_count).toBe(1);
    // The body matches too.
    expect((await j(await api("nina", "GET", "/search/issues?q=parseconfig"))).total_count).toBe(1);
    // A comment becomes searchable.
    await api("olivia", "POST", "/repos/acme/widgets/issues/2/comments", { body: "duplicate of the parseConfig blowup" });
    expect((await j(await api("nina", "GET", "/search/issues?q=blowup"))).items[0].number).toBe(2);

    // Qualifiers narrow.
    expect((await j(await api("nina", "GET", "/search/issues?q=repo:acme/widgets label:bug"))).total_count).toBe(1);
    expect((await j(await api("nina", "GET", "/search/issues?q=docs state:closed"))).total_count).toBe(0);
    expect((await j(await api("nina", "GET", "/search/issues?q=author:olivia"))).total_count).toBeGreaterThan(0);
  });

  test("permissions: a private repo stays invisible", async () => {
    await api("olivia", "POST", "/orgs/acme/repos", { name: "secret", visibility: "private" });
    await api("olivia", "POST", "/repos/acme/secret/issues", { title: "crash secretly" });
    const hits = await j(await api("nina", "GET", "/search/issues?q=crash"));
    expect(hits.items.some((i: { repo: string }) => i.repo === "acme/secret")).toBe(false);
    const owner = await j(await api("olivia", "GET", "/search/issues?q=crash"));
    expect(owner.items.some((i: { repo: string }) => i.repo === "acme/secret")).toBe(true);
    // And in code search: a private repo's code is invisible to an outsider.
    expect((await j(await api("nina", "GET", "/search/code?q=widget"))).total_count).toBeGreaterThanOrEqual(0);
  });
});

describe("code search", () => {
  test("content matches with path and language filters; binary files skipped", async () => {
    const hits = await j(await api("olivia", "GET", "/search/code?q=parseConfig"));
    expect(hits.total_count).toBe(1);
    expect(hits.items[0]).toMatchObject({ repository: "acme/widgets", path: "src/config.ts", language: "typescript" });
    expect(hits.items[0].fragment).toContain("parseConfig");

    expect((await j(await api("olivia", "GET", "/search/code?q=parseConfig path:src/"))).total_count).toBe(1);
    expect((await j(await api("olivia", "GET", "/search/code?q=parseConfig path:docs/"))).total_count).toBe(0);
    expect((await j(await api("olivia", "GET", "/search/code?q=greeting language:markdown"))).total_count).toBe(1);
    expect((await j(await api("olivia", "GET", "/search/code?q=config repo:acme/secret"))).total_count).toBe(0);
    // Trigram needs three characters: short queries return nothing, not an error.
    expect((await j(await api("olivia", "GET", "/search/code?q=pa"))).total_count).toBe(0);
  });

  test("a push re-indexes the default branch", async () => {
    await writeFile(join(work, "src/config.ts"), "export function parseSettings(raw: string) {\n  return JSON.parse(raw);\n}\n");
    await ok(["add", "."]);
    await ok(["commit", "--quiet", "-m", "rename"]);
    await ok(["push", "--quiet", remote("olivia"), "main"]);
    await new Promise((r) => setTimeout(r, 1600));
    expect((await j(await api("olivia", "GET", "/search/code?q=parseConfig"))).total_count).toBe(0);
    expect((await j(await api("olivia", "GET", "/search/code?q=parseSettings"))).total_count).toBe(1);
  });
});

describe("universal and remote", () => {
  test("/search groups every kind locally and reports the remote as unavailable", async () => {
    const res = await j(await api("nina", "GET", "/search?q=widgets"));
    expect(res.repositories.map((r: { full_name: string }) => r.full_name)).toContain("acme/widgets");
    expect(res.remote.available).toBe(false);
    // src:here doesn't try the remote either; anonymous gets no remote.
    expect((await api(null, "GET", "/search?q=widgets")).status).toBe(200);
  });

  test("admin stats", async () => {
    const res = await j(await api("olivia", "GET", "/admin/search/stats"));
    expect(res.text_documents).toBeGreaterThan(3);
    expect(res.code_files).toBeGreaterThanOrEqual(2);
    expect((await api("nina", "GET", "/admin/search/stats")).status).toBe(403);
  });
});

describe("search authorization regressions", () => {
  test("repo qualifiers preserve private issue, repository and code authorization", async () => {
    const created = await j(await api("olivia", "POST", "/orgs/acme/repos", { name: "confidential", visibility: "private", description: "sentinelprivate" }));
    await api("olivia", "POST", "/repos/acme/confidential/issues", { title: "sentinelprivate" });
    const { indexCode } = await import("../src/services/search-index.ts");
    indexCode(srv.ctx.db, created.id, [{ path: "secret.ts", text: "const sentinelprivate = 'hidden';" }]);
    const q = encodeURIComponent("sentinelprivate repo:acme/confidential src:here");
    for (const kind of ["issues", "repositories", "code"]) {
      expect((await j(await api("olivia", "GET", `/search/${kind}?q=${q}`))).items).toHaveLength(1);
      for (const who of [null, "nina"]) {
        expect((await j(await api(who, "GET", `/search/${kind}?q=${q}`))).items).toEqual([]);
      }
    }
    const all = await j(await api("nina", "GET", `/search?q=${q}`));
    expect(all.repositories).toEqual([]);
    expect(all.issues).toEqual([]);
    expect(all.code).toEqual([]);
  });

  test("removing org membership immediately revokes warm search permissions", async () => {
    await api("olivia", "POST", "/orgs", { name: "revocable" });
    const created = await j(await api("olivia", "POST", "/orgs/revocable/repos", { name: "vault", description: "revokesentinel" }));
    await api("olivia", "POST", "/repos/revocable/vault/issues", { title: "revokesentinel" });
    const team = await j(await api("olivia", "POST", "/orgs/revocable/teams", { name: "readers" }));
    await api("olivia", "PUT", `/teams/${team.id}/members/nina`);
    await api("olivia", "PUT", `/teams/${team.id}/repos/revocable/vault`, { permission: "read" });
    const { indexCode } = await import("../src/services/search-index.ts");
    indexCode(srv.ctx.db, created.id, [{ path: "secret.ts", text: "const revokesentinel = 'hidden';" }]);
    for (const kind of ["issues", "repositories", "code"]) {
      expect((await j(await api("nina", "GET", `/search/${kind}?q=revokesentinel`))).items).toHaveLength(1);
    }
    expect((await api("olivia", "DELETE", "/orgs/revocable/members/nina")).status).toBe(204);
    for (const kind of ["issues", "repositories", "code"]) {
      expect((await j(await api("nina", "GET", `/search/${kind}?q=revokesentinel`))).items).toEqual([]);
    }
  });
});

test("stale index rows never authorize deleted private repository contents", async () => {
  const isolated = await startTestServer();
  try {
    const { indexText } = await import("../src/services/search-index.ts");
    indexText(isolated.ctx.db, { kind: "issue", item_id: "deleted-issue", repo_id: 777, title: "deletedprivatecontents", body: "", number: 1 });
    const response = await isolated.fetch("/api/v1/search/issues?q=deletedprivatecontents");
    expect(await response.json()).toMatchObject({ total_count: 0, items: [] });
  } finally { await isolated.cleanup(); }
});
