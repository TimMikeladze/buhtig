import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cleanPath, isSafeRef } from "../src/services/browse.ts";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { runGit, startTestServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
const tokens: Record<string, string> = {};
const sha: Record<string, string> = {};

const as = (who: string | null): Record<string, string> => (who ? { authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" } : {});
const get = (who: string | null, path: string) => srv.fetch(`/api/v1/repos/olivia/lib${path}`, { headers: as(who) });
const json = async (who: string | null, path: string) => {
  const res = await get(who, path);
  expect(res.status).toBe(200);
  return (await res.json()) as any;
};

let work: string;
const IDENT = (n: number) => ({
  GIT_AUTHOR_NAME: "Ada Author",
  GIT_AUTHOR_EMAIL: "ada@example.com",
  GIT_COMMITTER_NAME: "Cy Committer",
  GIT_COMMITTER_EMAIL: "cy@example.com",
  GIT_AUTHOR_DATE: `2024-01-0${n}T10:00:00Z`,
  GIT_COMMITTER_DATE: `2024-01-0${n}T11:00:00Z`,
});
async function ok(args: string[], env: Record<string, string> = {}): Promise<string> {
  const r = await runGit(args, { cwd: work, env });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
async function write(path: string, content: string | Uint8Array) {
  await mkdir(dirname(join(work, path)), { recursive: true });
  await writeFile(join(work, path), content);
}
async function commit(n: number, message: string): Promise<string> {
  await ok(["add", "-A"]);
  await ok(["commit", "--quiet", "-m", message], IDENT(n));
  return ok(["rev-parse", "HEAD"]);
}

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["olivia", "outsider"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: "password-" + name });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  const created = await srv.fetch("/api/v1/user/repos", { method: "POST", headers: as("olivia"), body: JSON.stringify({ name: "lib" }) });
  expect(created.status).toBe(201);
  // A repo with nothing pushed yet.
  await srv.fetch("/api/v1/user/repos", { method: "POST", headers: as("olivia"), body: JSON.stringify({ name: "empty", visibility: "public" }) });

  work = join(srv.tmp, "work");
  await mkdir(work, { recursive: true });
  await ok(["init", "--quiet", "--initial-branch=main"]);
  await write("README.md", "# lib\n");
  await write("src/a.txt", "one\ntwo\nthree\n");
  await write("src/deep/b.txt", "bee\n");
  await write("logo.bin", new Uint8Array([0, 1, 2, 3, 255]));
  await write("data.json", '{"a":1}\n');
  await write("page.html", "<script>alert(1)</script>\n");
  await write("nested dir/with space.txt", "spaced\n");
  sha.c1 = await commit(1, "initial commit\n\nwith a body");
  await ok(["tag", "v1"]);
  await write("src/a.txt", "one\nTWO\nthree\nfour\n");
  await ok(["mv", "src/deep/b.txt", "src/deep/renamed.txt"]);
  sha.c2 = await commit(2, "edit a, rename b");
  await ok(["tag", "-a", "v2", "-m", "release two"], IDENT(2));
  await ok(["checkout", "--quiet", "-b", "feature/x", sha.c1!]);
  await write("feature.txt", "feature\n");
  sha.f1 = await commit(3, "feature work");
  await ok(["checkout", "--quiet", "main"]);
  await write("src/a.txt", "one\nTWO\nthree\nfour\nfive\n");
  sha.c3 = await commit(4, "more on main");

  const u = new URL(`${srv.url}/olivia/lib.git`);
  u.username = "olivia";
  u.password = tokens.olivia!;
  await ok(["push", "--quiet", u.toString(), "main", "feature/x", "v1", "v2"]);
});
afterAll(async () => {
  await srv.cleanup();
});

describe("branches and tags", () => {
  test("branches list names, tip commits and the default", async () => {
    const branches = await json("olivia", "/branches");
    expect(branches).toEqual([
      { name: "feature/x", commit: { sha: sha.f1 }, default: false },
      { name: "main", commit: { sha: sha.c3 }, default: true },
    ]);
  });

  test("tags point at commits; annotated tags also carry the tag object", async () => {
    const tags = await json("olivia", "/tags");
    expect(tags).toHaveLength(2);
    expect(tags[0]).toEqual({ name: "v1", commit: { sha: sha.c1 }, tag_sha: null, annotated: false });
    expect(tags[1]).toMatchObject({ name: "v2", commit: { sha: sha.c2 }, annotated: true });
    expect(tags[1].tag_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(tags[1].tag_sha).not.toBe(sha.c2);
  });

  test("branches paginate with a Link header", async () => {
    const res = await get("olivia", "/branches?per_page=1");
    expect((await res.json()) as any[]).toHaveLength(1);
    expect(res.headers.get("link")).toContain('rel="next"');
  });
});

describe("commits", () => {
  test("lists history newest first with the documented shape", async () => {
    const commits = await json("olivia", "/commits");
    expect(commits.map((c: any) => c.sha)).toEqual([sha.c3, sha.c2, sha.c1]);
    expect(commits[2]).toEqual({
      sha: sha.c1,
      tree: expect.stringMatching(/^[0-9a-f]{40}$/),
      parents: [],
      author: { name: "Ada Author", email: "ada@example.com", date: "2024-01-01T10:00:00Z" },
      committer: { name: "Cy Committer", email: "cy@example.com", date: "2024-01-01T11:00:00Z" },
      message: "initial commit\n\nwith a body",
    });
    expect(commits[0].parents).toEqual([sha.c2]);
  });

  test("selects a ref (branch with a slash, tag, sha) and filters by path", async () => {
    expect((await json("olivia", "/commits?sha=feature/x")).map((c: any) => c.sha)).toEqual([sha.f1, sha.c1]);
    expect((await json("olivia", "/commits?sha=v1")).map((c: any) => c.sha)).toEqual([sha.c1]);
    expect((await json("olivia", `/commits?sha=${sha.c2!.slice(0, 10)}`)).map((c: any) => c.sha)).toEqual([sha.c2, sha.c1]);
    expect((await json("olivia", "/commits?path=src/a.txt")).map((c: any) => c.sha)).toEqual([sha.c3, sha.c2, sha.c1]);
    expect((await json("olivia", "/commits?path=README.md")).map((c: any) => c.sha)).toEqual([sha.c1]);
  });

  test("paginates", async () => {
    const p1 = await get("olivia", "/commits?per_page=2");
    expect(((await p1.json()) as any[]).map((c) => c.sha)).toEqual([sha.c3, sha.c2]);
    expect(p1.headers.get("link")).toContain('rel="next"');
    const p2 = await get("olivia", "/commits?per_page=2&page=2");
    expect(((await p2.json()) as any[]).map((c) => c.sha)).toEqual([sha.c1]);
    expect(p2.headers.get("link")).toContain('rel="prev"');
    expect(p2.headers.get("link")).not.toContain('rel="next"');
  });

  test("unknown or option-like refs are 404, never read as options", async () => {
    expect((await get("olivia", "/commits?sha=nope")).status).toBe(404);
    expect((await get("olivia", "/commits?sha=--all")).status).toBe(404);
    expect((await get("olivia", "/commits?sha=main..v1")).status).toBe(404);
    expect((await get("olivia", "/commits?path=../etc")).status).toBe(400);
  });

  test("commit detail has files and stats, with renames and patches", async () => {
    const d = await json("olivia", `/commits/${sha.c2}`);
    expect(d).toMatchObject({ sha: sha.c2, parents: [sha.c1], message: "edit a, rename b", stats: { additions: 2, deletions: 1, total: 3 } });
    expect(d.files).toEqual([
      { filename: "src/a.txt", status: "modified", additions: 2, deletions: 1, changes: 3, patch: expect.stringContaining("+TWO") },
      { filename: "src/deep/renamed.txt", status: "renamed", previous_filename: "src/deep/b.txt", additions: 0, deletions: 0, changes: 0 },
    ]);
    expect(d.files[0].patch).toStartWith("@@ ");
  });

  test("a root commit lists every file as added; binary files have no patch", async () => {
    const d = await json("olivia", `/commits/${sha.c1}`);
    expect(d.files.every((f: any) => f.status === "added")).toBe(true);
    const bin = d.files.find((f: any) => f.filename === "logo.bin");
    expect(bin).toMatchObject({ binary: true, additions: 0 });
    expect(bin.patch).toBeUndefined();
    expect(d.files.find((f: any) => f.filename === "nested dir/with space.txt")).toMatchObject({ additions: 1 });
    expect(d.stats.additions).toBe(1 + 3 + 1 + 1 + 1 + 1);
  });

  test("commit detail accepts a branch or tag name, and 404s on garbage", async () => {
    expect((await json("olivia", "/commits/v1")).sha).toBe(sha.c1);
    expect((await json("olivia", "/commits/main")).sha).toBe(sha.c3);
    expect((await get("olivia", "/commits/0000000000000000000000000000000000000000")).status).toBe(404);
    expect((await get("olivia", "/commits/--output=x")).status).toBe(404);
  });
});

describe("paths", () => {
  test("lists every path at a ref, for the file tree", async () => {
    const p = await json("olivia", "/paths/main");
    expect(p).toMatchObject({ ref: "main", commit: sha.c3, truncated: false });
    expect(p.paths).toContain("src/a.txt");
    expect(p.paths).toContain("nested dir/with space.txt");
    expect(p.paths).not.toContain("src");
    expect((await json("olivia", "/paths/feature/x")).ref).toBe("feature/x");
    expect((await get("olivia", "/paths/nope")).status).toBe(404);
  });
});

describe("tree", () => {
  test("lists the root at a branch", async () => {
    const t = await json("olivia", "/tree/main");
    expect(t).toMatchObject({ ref: "main", commit: sha.c3, path: "", type: "tree" });
    expect(t.entries.map((e: any) => [e.name, e.type])).toEqual([
      ["README.md", "blob"],
      ["data.json", "blob"],
      ["logo.bin", "blob"],
      ["nested dir", "tree"],
      ["page.html", "blob"],
      ["src", "tree"],
    ]);
    expect(t.entries[0]).toEqual({ name: "README.md", path: "README.md", type: "blob", mode: "100644", sha: expect.any(String), size: 6 });
    expect(t.entries[5]).toMatchObject({ type: "tree", mode: "040000", size: null });
  });

  test("lists a subdirectory, with encoded spaces and a slashed ref", async () => {
    const t = await json("olivia", "/tree/main/src/deep");
    expect(t.entries.map((e: any) => e.path)).toEqual(["src/deep/renamed.txt"]);
    const s = await json("olivia", "/tree/main/nested%20dir");
    expect(s.entries.map((e: any) => e.path)).toEqual(["nested dir/with space.txt"]);
    const f = await json("olivia", "/tree/feature/x");
    expect(f).toMatchObject({ ref: "feature/x", commit: sha.f1 });
    expect(f.entries.map((e: any) => e.name)).toContain("feature.txt");
    const fs = await json("olivia", "/tree/feature/x/src");
    expect(fs).toMatchObject({ ref: "feature/x", path: "src" });
  });

  test("tags and shas work as refs; a file path returns its metadata", async () => {
    expect((await json("olivia", "/tree/v1/src")).entries.map((e: any) => e.name)).toEqual(["a.txt", "deep"]);
    expect((await json("olivia", `/tree/${sha.c1}`)).commit).toBe(sha.c1);
    const file = await json("olivia", "/tree/main/src/a.txt");
    expect(file).toMatchObject({ type: "blob", path: "src/a.txt", entry: { name: "a.txt", size: 24, mode: "100644" } });
    expect(file.entries).toBeUndefined();
  });

  test("bad refs and paths are rejected", async () => {
    expect((await get("olivia", "/tree/nope")).status).toBe(404);
    expect((await get("olivia", "/tree/main/missing")).status).toBe(404);
    // fetch() normalizes literal `..` segments away, so only encoded slashes can smuggle one in.
    expect((await get("olivia", "/tree/main/src%2F..%2FREADME.md")).status).toBe(400);
    expect((await get("olivia", "/tree/main/src/%2E%2E%2FREADME.md")).status).toBe(400);
    expect((await get("olivia", "/tree/main/src%2Fa.txt")).status).toBe(400);
    expect((await get("olivia", "/tree/main/%zz")).status).toBe(400);
    expect((await get("olivia", "/tree/-h")).status).toBe(404);
    expect((await get("olivia", "/tree/")).status).toBe(400);
  });
});

describe("raw", () => {
  test("serves file bytes with a fitting content type", async () => {
    const txt = await get("olivia", "/raw/main/src/a.txt");
    expect(txt.status).toBe(200);
    expect(txt.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await txt.text()).toBe("one\nTWO\nthree\nfour\nfive\n");

    const old = await get("olivia", "/raw/v1/src/a.txt");
    expect(await old.text()).toBe("one\ntwo\nthree\n");

    const bin = await get("olivia", "/raw/main/logo.bin");
    expect(bin.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await bin.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2, 3, 255]));

    const j = await get("olivia", "/raw/main/data.json");
    expect(j.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await j.json()).toEqual({ a: 1 });

    const sp = await get("olivia", "/raw/main/nested%20dir/with%20space.txt");
    expect(await sp.text()).toBe("spaced\n");
  });

  test("html is never served as html", async () => {
    const res = await get("olivia", "/raw/main/page.html");
    expect(res.headers.get("content-type")).toStartWith("text/plain");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    await res.arrayBuffer();
  });

  test("directories, missing files and traversal are refused", async () => {
    expect((await get("olivia", "/raw/main/src")).status).toBe(400);
    expect((await get("olivia", "/raw/main")).status).toBe(400);
    expect((await get("olivia", "/raw/main/nope.txt")).status).toBe(404);
    expect((await get("olivia", "/raw/main/src%2F..%2F..%2Fetc%2Fpasswd")).status).toBe(400);
    expect((await get("olivia", "/raw/nope/README.md")).status).toBe(404);
  });
});

describe("path validation", () => {
  test("cleanPath rejects dot segments, empty parts and control characters", () => {
    expect(cleanPath(["a", "b"])).toBe("a/b");
    expect(cleanPath([])).toBe("");
    for (const bad of [[".."], ["a", ".."], ["."], ["a", "", "b"], ["a\0b"], ["a/b"], ["a\nb"]]) {
      expect(() => cleanPath(bad)).toThrow();
    }
  });

  test("isSafeRef rejects options and revision expressions", () => {
    for (const bad of ["-x", "--all", "a..b", "HEAD~1", "a^", "a:b", "@{u}", "a b", "", "/a", "a/", "a//b"]) expect(isSafeRef(bad)).toBe(false);
    for (const good of ["main", "feature/x", "v1.0", "release-2", "abc123"]) expect(isSafeRef(good)).toBe(true);
  });
});

describe("compare", () => {
  test("ahead: commits oldest first, files from the merge base", async () => {
    const c = await json("olivia", "/compare/v1...main");
    expect(c).toMatchObject({
      base: "v1",
      head: "main",
      base_commit: sha.c1,
      head_commit: sha.c3,
      merge_base_commit: sha.c1,
      status: "ahead",
      ahead_by: 2,
      behind_by: 0,
      total_commits: 2,
    });
    expect(c.commits.map((x: any) => x.sha)).toEqual([sha.c2, sha.c3]);
    expect(c.files.map((f: any) => f.filename).sort()).toEqual(["src/a.txt", "src/deep/renamed.txt"]);
    expect(c.files.find((f: any) => f.filename === "src/deep/renamed.txt").previous_filename).toBe("src/deep/b.txt");
    expect(c.stats).toEqual({ additions: 3, deletions: 1, total: 4 });
  });

  test("diverged branches, including a slashed name", async () => {
    const c = await json("olivia", "/compare/main...feature/x");
    expect(c).toMatchObject({ status: "diverged", ahead_by: 1, behind_by: 2, merge_base_commit: sha.c1 });
    expect(c.commits.map((x: any) => x.sha)).toEqual([sha.f1]);
    expect(c.files.map((f: any) => f.filename)).toEqual(["feature.txt"]);
  });

  test("behind and identical", async () => {
    expect(await json("olivia", "/compare/main...v1")).toMatchObject({ status: "behind", ahead_by: 0, behind_by: 2, files: [] });
    const same = await json("olivia", "/compare/main...main");
    expect(same).toMatchObject({ status: "identical", commits: [], files: [], stats: { total: 0 } });
  });

  test("bad input", async () => {
    expect((await get("olivia", "/compare/main")).status).toBe(400);
    expect((await get("olivia", "/compare/main...")).status).toBe(400);
    expect((await get("olivia", "/compare/main...nope")).status).toBe(404);
    expect((await get("olivia", "/compare/--all...main")).status).toBe(404);
  });
});

describe("access", () => {
  test("a reader without access gets 404 on every browse route", async () => {
    for (const path of ["/branches", "/tags", "/commits", `/commits/${sha.c1}`, "/tree/main", "/tree/main/src", "/raw/main/README.md", "/compare/v1...main"]) {
      for (const who of ["outsider", null]) {
        const res = await get(who, path);
        expect(res.status).toBe(404);
        expect(((await res.json()) as any).error.code).toBe("not_found");
      }
    }
  });

  test("the owner can read, and a public repo is readable anonymously", async () => {
    expect((await get("olivia", "/branches")).status).toBe(200);
    const res = await srv.fetch("/api/v1/repos/olivia/empty/branches");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("an empty repo has no commits and nothing to browse", async () => {
    const res = await srv.fetch("/api/v1/repos/olivia/empty/commits");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect((await srv.fetch("/api/v1/repos/olivia/empty/tree/main")).status).toBe(404);
  });

  test("granting read access opens the routes", async () => {
    expect((await srv.fetch("/api/v1/repos/olivia/lib/collaborators/outsider", { method: "PUT", headers: as("olivia"), body: JSON.stringify({ permission: "read" }) })).status).toBeLessThan(300);
    expect((await get("outsider", "/branches")).status).toBe(200);
    expect((await get("outsider", "/raw/main/README.md")).status).toBe(200);
  });
});
