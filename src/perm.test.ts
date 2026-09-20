import { describe, expect, test } from "bun:test";
import { atLeast, maxPermission, NO_FACTS, repoPermission, type Grant, type OrgRole, type Permission, type PermFacts, type Visibility } from "./perm.ts";

const ME = { id: "user-7" };
const visibilities: Visibility[] = ["private", "internal", "public"];

const userRepo = (visibility: Visibility, ownerUserId = "user-1") => ({ visibility, ownerUserId, ownerOrgId: null });
const orgRepo = (visibility: Visibility) => ({ visibility, ownerUserId: null, ownerOrgId: "org-3" });
const facts = (f: Partial<PermFacts>): PermFacts => ({ ...NO_FACTS, ...f });

describe("repoPermission: anonymous", () => {
  test.each(visibilities)("%s repo", (v) => {
    expect(repoPermission(null, userRepo(v))).toBe(v === "public" ? "read" : "none");
    expect(repoPermission(null, orgRepo(v))).toBe(v === "public" ? "read" : "none");
  });
  test("facts are ignored without an actor", () => {
    expect(repoPermission(null, orgRepo("private"), facts({ orgRole: "owner", collaborator: "admin" }))).toBe("none");
  });
});

describe("repoPermission: signed-in stranger", () => {
  const expected: Record<Visibility, Permission> = { private: "none", internal: "read", public: "read" };
  test.each(visibilities)("%s repo", (v) => {
    expect(repoPermission(ME, userRepo(v))).toBe(expected[v]);
    expect(repoPermission(ME, orgRepo(v))).toBe(expected[v]);
  });
  test("org membership alone grants nothing on a private repo", () => {
    expect(repoPermission(ME, orgRepo("private"), facts({ orgRole: "member" }))).toBe("none");
  });
});

describe("repoPermission: owner and org roles, every visibility", () => {
  test.each(visibilities)("%s: user owner is admin", (v) => {
    expect(repoPermission(ME, userRepo(v, ME.id))).toBe("admin");
  });
  test.each(visibilities)("%s: another user's ownership does not count", (v) => {
    expect(repoPermission(ME, userRepo(v, "user-99"))).toBe(v === "private" ? "none" : "read");
  });
  test.each(visibilities)("%s: org owner is admin", (v) => {
    expect(repoPermission(ME, orgRepo(v), facts({ orgRole: "owner" }))).toBe("admin");
  });
  test("an org role on a user-owned repo means nothing", () => {
    expect(repoPermission(ME, userRepo("private"), facts({ orgRole: "owner" }))).toBe("none");
  });
  test.each(visibilities)("%s: plain org member falls back to visibility", (v) => {
    expect(repoPermission(ME, orgRepo(v), facts({ orgRole: "member" }))).toBe(v === "private" ? "none" : "read");
  });
});

describe("repoPermission: team grants and collaborators, every level and visibility", () => {
  const grants: Grant[] = ["read", "write", "admin"];
  for (const v of visibilities) {
    for (const g of grants) {
      test(`${v}: team grant ${g}`, () => {
        expect(repoPermission(ME, orgRepo(v), facts({ orgRole: "member", teamGrants: [g] }))).toBe(g);
      });
      test(`${v}: collaborator ${g}`, () => {
        expect(repoPermission(ME, userRepo(v), facts({ collaborator: g }))).toBe(g);
      });
    }
  }
  test("the highest of several team grants wins", () => {
    expect(repoPermission(ME, orgRepo("private"), facts({ teamGrants: ["read", "write", "read"] }))).toBe("write");
  });
  test("max across team grant, collaborator and org owner", () => {
    expect(repoPermission(ME, orgRepo("private"), facts({ teamGrants: ["write"], collaborator: "read" }))).toBe("write");
    expect(repoPermission(ME, orgRepo("private"), facts({ teamGrants: ["read"], collaborator: "admin" }))).toBe("admin");
    expect(repoPermission(ME, orgRepo("private"), facts({ orgRole: "owner", teamGrants: ["read"] }))).toBe("admin");
  });
  test("a read grant never lowers what visibility or ownership gives", () => {
    const roles: (OrgRole | null)[] = [null, "member", "owner"];
    for (const role of roles) {
      const base = repoPermission(ME, orgRepo("public"), facts({ orgRole: role }));
      expect(atLeast(repoPermission(ME, orgRepo("public"), facts({ orgRole: role, teamGrants: ["read"] })), base)).toBe(true);
    }
  });
});

describe("helpers", () => {
  test("maxPermission and atLeast order none < read < write < admin", () => {
    expect(maxPermission()).toBe("none");
    expect(maxPermission("read", "admin", "write")).toBe("admin");
    expect(atLeast("write", "read")).toBe(true);
    expect(atLeast("read", "write")).toBe(false);
    expect(atLeast("none", "none")).toBe(true);
  });
});
