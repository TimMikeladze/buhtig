import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createToken } from "../src/services/tokens.ts";
import { createUser } from "../src/services/users.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

/** Org invitations: buhtig sends no mail, so an invitation waits for the invitee in the app. */
let srv: TestServer;
const tokens: Record<string, string> = {};

async function api(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  return srv.fetch(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
// biome-ignore lint/suspicious/noExplicitAny: test helper
const j = async (r: Response): Promise<any> => r.json();

beforeAll(async () => {
  srv = await startTestServer();
  for (const name of ["ida", "ned", "pia", "stranger"]) {
    const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: name, email: `${name}@example.com`, password: `password-${name}` });
    tokens[name] = createToken(srv.ctx.db, user.id, { name: "t" }).token;
  }
  expect((await api("ida", "POST", "/orgs", { name: "kite" })).status).toBe(201);
});
afterAll(() => srv.cleanup());

describe("org invitations", () => {
  let inviteId: string;

  test("an owner invites a user, who sees it pending", async () => {
    const res = await api("ida", "POST", "/orgs/kite/invitations", { username: "ned", role: "member" });
    expect(res.status).toBe(201);
    const invite = await j(res);
    expect(invite).toMatchObject({ org: "kite", username: "ned", role: "member", status: "pending", inviter: "ida" });
    inviteId = invite.id;

    const mine = await j(await api("ned", "GET", "/user/invitations"));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: inviteId, org: "kite" });

    // Being invited is not being a member.
    expect((await api("ned", "GET", "/orgs/kite/members")).status).toBe(403);
  });

  test("only owners invite, and only to orgs they own", async () => {
    expect((await api("stranger", "POST", "/orgs/kite/invitations", { username: "pia" })).status).toBe(403);
    expect((await api("ida", "POST", "/orgs/kite/invitations", { username: "nobody" })).status).toBe(404);
    expect((await api("ida", "POST", "/orgs/kite/invitations", { username: "ida" })).status).toBe(409);
  });

  test("someone else's invitation is a 404, not a hint", async () => {
    expect((await api("pia", "POST", `/user/invitations/${inviteId}/accept`)).status).toBe(404);
  });

  test("accepting joins the org", async () => {
    const res = await api("ned", "POST", `/user/invitations/${inviteId}/accept`);
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ status: "accepted" });

    const members = await j(await api("ned", "GET", "/orgs/kite/members"));
    expect(members.map((m: { username: string }) => m.username).sort()).toEqual(["ida", "ned"]);
    expect((await api("ned", "GET", "/user/invitations")).status).toBe(200);
    expect(await j(await api("ned", "GET", "/user/invitations"))).toHaveLength(0);

    // An invitation is good once.
    expect((await api("ned", "POST", `/user/invitations/${inviteId}/accept`)).status).toBe(409);
  });

  test("rejecting leaves the org alone", async () => {
    const invite = await j(await api("ida", "POST", "/orgs/kite/invitations", { username: "pia" }));
    expect((await api("pia", "POST", `/user/invitations/${invite.id}/reject`)).status).toBe(200);
    const members = await j(await api("ida", "GET", "/orgs/kite/members"));
    expect(members.map((m: { username: string }) => m.username)).not.toContain("pia");
  });

  test("an owner can cancel a pending invitation", async () => {
    const invite = await j(await api("ida", "POST", "/orgs/kite/invitations", { username: "stranger" }));
    const list = await j(await api("ida", "GET", "/orgs/kite/invitations"));
    expect(list.some((i: { id: string }) => i.id === invite.id)).toBe(true);

    expect((await api("ida", "DELETE", `/orgs/kite/invitations/${invite.id}`)).status).toBe(204);
    expect(await j(await api("stranger", "GET", "/user/invitations"))).toHaveLength(0);
    expect((await api("stranger", "POST", `/user/invitations/${invite.id}/accept`)).status).toBe(409);
  });
});
