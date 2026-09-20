import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import type { AppEnv } from "../server.ts";
import {
  acceptInvitation,
  cancelInvitation,
  inviteMember,
  listOrgInvitations,
  listUserInvitations,
  rejectInvitation,
} from "../services/invitations.ts";
import { ctxOf, loadOrg, parseTextId, requireOrgOwner } from "./access.ts";
import { parseBody } from "./errors.ts";
import { paginate } from "./paginate.ts";

const inviteBody = z.object({
  username: z.string().min(1).max(39),
  role: z.enum(["owner", "member"]).optional().default("member"),
});

/** Org invitations: buhtig sends no mail, so an invitation waits for the invitee on `/invitations`. */
export const invitationsRouter = new Hono<AppEnv>();

invitationsRouter.get("/orgs/:org/invitations", (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  return c.json(paginate(c, listOrgInvitations(ctxOf(c).db, org)));
});

invitationsRouter.post("/orgs/:org/invitations", async (c) => {
  const org = loadOrg(c, c.req.param("org"));
  const inviter = requireOrgOwner(c, org);
  const body = await parseBody(c, inviteBody);
  return c.json(inviteMember(ctxOf(c).db, org, inviter, body.username, body.role), 201);
});

invitationsRouter.delete("/orgs/:org/invitations/:id", (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  cancelInvitation(ctxOf(c).db, org, parseTextId(c.req.param("id")));
  return c.body(null, 204);
});

invitationsRouter.get("/user/invitations", (c) => {
  const { user } = requireAuth(c);
  return c.json(listUserInvitations(ctxOf(c).db, user));
});

invitationsRouter.post("/user/invitations/:id/accept", (c) => {
  const { user } = requireAuth(c);
  return c.json(acceptInvitation(ctxOf(c).db, user, parseTextId(c.req.param("id"))));
});

invitationsRouter.post("/user/invitations/:id/reject", (c) => {
  const { user } = requireAuth(c);
  return c.json(rejectInvitation(ctxOf(c).db, user, parseTextId(c.req.param("id"))));
});
