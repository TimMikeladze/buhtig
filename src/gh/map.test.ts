import { describe, expect, test } from "bun:test";
import * as m from "./map.ts";

describe("mapUser", () => {
  test("maps a GitHub user into buhtig's session shape", () => {
    expect(m.mapUser({ id: 42, login: "tim", email: null, created_at: "2020-01-01T00:00:00Z" })).toEqual({
      id: "42",
      username: "tim",
      email: "",
      is_admin: false,
      created_at: "2020-01-01T00:00:00Z",
    });
  });
});

describe("mapRepo", () => {
  const gh = {
    id: 1,
    name: "hello",
    full_name: "acme/hello",
    description: null,
    private: true,
    visibility: "private",
    default_branch: "main",
    created_at: "2024-01-01T00:00:00Z",
    owner: { login: "acme", type: "Organization" },
    permissions: { admin: false, maintain: false, push: true, pull: true },
  };

  test("maps owner type, visibility and permission", () => {
    const repo = m.mapRepo(gh);
    expect(repo).toMatchObject({ owner: "acme", owner_type: "org", visibility: "private", permission: "write", default_branch: "main", description: "" });
  });

  test("admin permission wins over push", () => {
    expect(m.mapRepo({ ...gh, permissions: { admin: true, push: true } }).permission).toBe("admin");
  });

  test("read-only falls through to read", () => {
    expect(m.mapRepo({ ...gh, permissions: { pull: true } }).permission).toBe("read");
  });
});

describe("mapIssue / mapPull", () => {
  const ghIssue = {
    number: 7,
    title: "Bug",
    body: null,
    state: "open",
    user: { id: 5, login: "ana" },
    labels: [{ id: 3, name: "bug", color: "ff0000", description: null }],
    assignees: [],
    comments: 2,
    closed_at: null,
    created_at: "2024-02-01T00:00:00Z",
    updated_at: "2024-02-02T00:00:00Z",
  };

  test("an issue maps without a kind of pull", () => {
    const issue = m.mapIssue(ghIssue);
    expect(issue.kind).toBe("issue");
    expect(issue.body).toBe("");
    expect(issue.user).toEqual({ id: "5", username: "ana" });
    expect(issue.labels[0]).toMatchObject({ name: "bug", color: "ff0000", description: "" });
  });

  test("anything with pull_request is a pull", () => {
    expect(m.mapIssue({ ...ghIssue, pull_request: {} }).kind).toBe("pull");
  });

  test("a pull maps head, base, draft, reviewers and mergeability", () => {
    const pull = m.mapPull({
      ...ghIssue,
      pull_request: {},
      head: { ref: "feature", sha: "abc" },
      base: { ref: "main", sha: "def" },
      draft: true,
      requested_reviewers: [{ id: 9, login: "reviewer" }],
      merged: false,
      mergeable: true,
      merge_commit_sha: null,
    });
    expect(pull.head).toMatchObject({ ref: "feature", sha: "abc", repo: null, label: "feature" });
    expect(pull.draft).toBe(true);
    expect(pull.requested_reviewers).toEqual(["reviewer"]);
    expect(pull.mergeable_state).toBe("clean");
    expect(m.mapPull({ ...ghIssue, pull_request: {}, mergeable: false }).mergeable_state).toBe("conflict");
    expect(m.mapPull({ ...ghIssue, pull_request: {}, mergeable: null }).mergeable_state).toBe("unknown");
    // A fork head carries its repo and the owner:branch label.
    const forked = m.mapPull({
      ...ghIssue,
      pull_request: {},
      head: { ref: "feature", sha: "abc", repo: { full_name: "someone/repo", owner: { login: "someone" } } },
    });
    expect(forked.head).toMatchObject({ repo: "someone/repo", label: "someone:feature" });
  });
});

describe("mapCommit", () => {
  test("author falls back to committer", () => {
    const commit = m.mapCommit({
      sha: "a1b2c3",
      commit: { message: "Fix", tree: { sha: "t1" }, author: null, committer: { name: "Ana", email: "a@x.io", date: "2024-03-01T00:00:00Z" } },
      parents: [{ sha: "p1" }],
    });
    expect(commit.author).toEqual({ name: "Ana", email: "a@x.io", date: "2024-03-01T00:00:00Z" });
    expect(commit.parents).toEqual(["p1"]);
    expect(commit.tree).toBe("t1");
  });
});

describe("mapFile", () => {
  test("files without a patch are binary, unknown statuses become changed", () => {
    const f = m.mapFile({ filename: "a.png", status: "weird", additions: 0, deletions: 0, changes: 0 });
    expect(f.status).toBe("changed");
    expect(f.binary).toBe(true);
  });

  test("statsOf sums", () => {
    expect(m.statsOf([m.mapFile({ additions: 2, deletions: 5 }), m.mapFile({ additions: 1 })])).toEqual({ additions: 3, deletions: 5, total: 8 });
  });
});

describe("mapTreeEntry", () => {
  test("contents types become git types with matching modes", () => {
    expect(m.mapTreeEntry({ name: "src", path: "src", type: "dir", sha: "s" })).toMatchObject({ type: "tree", mode: "040000", size: null });
    expect(m.mapTreeEntry({ name: "a.ts", path: "a.ts", type: "file", sha: "s", size: 12 })).toMatchObject({ type: "blob", mode: "100644", size: 12 });
    expect(m.mapTreeEntry({ name: "v", path: "v", type: "submodule", sha: "s" })).toMatchObject({ type: "commit", mode: "160000", size: null });
  });
});
