import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import type { AppEnv } from "../server.ts";
import { createToken, listTokens, revokeToken } from "../services/tokens.ts";
import { createUser, getUserByUsername } from "../services/users.ts";
import { ApiError, forbidden, notFound, parseBody } from "./errors.ts";

const createUserBody = z.object({
  username: z.string().min(1).max(39),
  email: z.string().min(3).max(254),
  password: z.string().min(1).max(1024),
  is_admin: z.boolean().optional().default(false),
});

const createTokenBody = z.object({
  name: z.string().min(1).max(100),
  expires_at: z.iso.datetime({ offset: true }).nullish(),
});

export const usersRouter = new Hono<AppEnv>();

usersRouter.get("/user", (c) => c.json(requireAuth(c).user));

/** Public profile: no email, no admin flag. */
usersRouter.get("/users/:name", (c) => {
  const user = getUserByUsername(c.get("ctx").db, c.req.param("name"));
  if (!user) throw notFound("User not found");
  return c.json({ id: user.id, username: user.username, created_at: user.created_at });
});

usersRouter.post("/admin/users", async (c) => {
  const { user } = requireAuth(c);
  if (!user.is_admin) throw forbidden("Admin access required");
  const body = await parseBody(c, createUserBody);
  const created = await createUser(c.get("ctx").db, {
    username: body.username,
    email: body.email,
    password: body.password,
    isAdmin: body.is_admin,
  });
  return c.json(created, 201);
});

usersRouter.get("/user/tokens", (c) => {
  const { user } = requireAuth(c);
  return c.json(listTokens(c.get("ctx").db, user.id));
});

usersRouter.post("/user/tokens", async (c) => {
  const { user } = requireAuth(c);
  const body = await parseBody(c, createTokenBody);
  const { token, record } = createToken(c.get("ctx").db, user.id, { name: body.name, expiresAt: body.expires_at });
  // The plaintext is shown here once and never again.
  return c.json({ ...record, token }, 201);
});

usersRouter.delete("/user/tokens/:id", (c) => {
  const { user } = requireAuth(c);
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(404, "not_found", "token not found");
  revokeToken(c.get("ctx").db, user.id, id);
  return c.body(null, 204);
});
