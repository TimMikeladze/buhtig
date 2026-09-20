import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.ts";
import type { AppEnv } from "../server.ts";
import { createToken, listTokens, revokeToken } from "../services/tokens.ts";
import { createUser, deleteUser, getUserByUsername, listUsers, setAdmin, setBanned, setPassword } from "../services/users.ts";
import { ApiError, forbidden, notFound, parseBody } from "./errors.ts";

const createUserBody = z.object({
  username: z.string().min(1).max(39),
  email: z.string().min(3).max(254),
  password: z.string().min(1).max(1024),
  is_admin: z.boolean().optional().default(false),
});

const updateUserBody = z.object({
  is_admin: z.boolean().optional(),
  banned: z.boolean().optional(),
  ban_reason: z.string().max(200).optional(),
});

const passwordBody = z.object({ password: z.string().min(1).max(1024) });

const createTokenBody = z.object({
  name: z.string().min(1).max(100),
  expires_at: z.iso.datetime({ offset: true }).nullish(),
});

export const usersRouter = new Hono<AppEnv>();

usersRouter.get("/user", (c) => c.json(requireAuth(c).user));

/** What the login screen may offer. Public: it is asked before anyone is signed in. */
usersRouter.get("/auth/providers", (c) => c.json({ password: true, github: Boolean(c.get("ctx").github) }));

/** Public profile: no email, no admin flag. */
usersRouter.get("/users/:name", (c) => {
  const user = getUserByUsername(c.get("ctx").db, c.req.param("name"));
  if (!user) throw notFound("User not found");
  return c.json({ id: user.id, username: user.username, created_at: user.created_at });
});

function requireAdmin(c: Context<AppEnv>) {
  const { user } = requireAuth(c);
  if (!user.is_admin) throw forbidden("Admin access required");
  return user;
}

/** Admin user management. Passwords and sessions are Better Auth's; these routes carry buhtig's name rules. */
usersRouter.get("/admin/users", (c) => {
  requireAdmin(c);
  return c.json(listUsers(c.get("ctx").db));
});

usersRouter.post("/admin/users", async (c) => {
  requireAdmin(c);
  const body = await parseBody(c, createUserBody);
  const { db, auth } = c.get("ctx");
  const created = await createUser(auth, db, {
    username: body.username,
    email: body.email,
    password: body.password,
    isAdmin: body.is_admin,
  });
  return c.json(created, 201);
});

usersRouter.patch("/admin/users/:name", async (c) => {
  const me = requireAdmin(c);
  const { db } = c.get("ctx");
  const target = getUserByUsername(db, c.req.param("name"));
  if (!target) throw notFound("User not found");
  const body = await parseBody(c, updateUserBody);
  if (target.id === me.id && (body.is_admin === false || body.banned === true)) {
    throw new ApiError(409, "conflict", "You cannot lock yourself out");
  }
  let updated = target;
  if (body.is_admin !== undefined) updated = setAdmin(db, updated, body.is_admin);
  if (body.banned !== undefined) updated = setBanned(db, updated, body.banned, body.ban_reason);
  return c.json(updated);
});

/** Resets someone's password and signs them out everywhere. */
usersRouter.post("/admin/users/:name/password", async (c) => {
  requireAdmin(c);
  const { db, auth } = c.get("ctx");
  const target = getUserByUsername(db, c.req.param("name"));
  if (!target) throw notFound("User not found");
  const body = await parseBody(c, passwordBody);
  await setPassword(auth, target, body.password);
  return c.body(null, 204);
});

/** Deletes the user and the repos they own. Their issues, comments and reviews stay, authored by a ghost. */
usersRouter.delete("/admin/users/:name", async (c) => {
  const me = requireAdmin(c);
  const ctx = c.get("ctx");
  const target = getUserByUsername(ctx.db, c.req.param("name"));
  if (!target) throw notFound("User not found");
  if (target.id === me.id) throw new ApiError(409, "conflict", "You cannot delete yourself");
  await deleteUser(ctx.auth, ctx.db, ctx.dataDir, target);
  return c.body(null, 204);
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
