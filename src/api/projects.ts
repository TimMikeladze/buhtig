import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import * as projects from "../services/projects.ts";
import { callerOf, ctxOf, loadOrg, parseId, requireOrgMember, requireRepo } from "./access.ts";
import { forbidden, notFound, parseBody, unauthorized } from "./errors.ts";
import { getRepo } from "../services/repos.ts";
import { permissionFor } from "../services/repos.ts";
import { paginate } from "./paginate.ts";

type C = Context<AppEnv>;

const fieldType = z.enum(["status", "text", "number", "date", "single_select", "iteration"]);
const newProjectBody = z.object({ title: z.string().min(1), short_description: z.string().max(512).optional() });
const projectPatchBody = z.object({
  title: z.string().min(1).optional(),
  short_description: z.string().max(512).optional(),
  readme: z.string().max(65536).optional(),
  state: z.enum(["open", "closed"]).optional(),
});
const fieldBody = z.object({ name: z.string().min(1), type: fieldType });
const fieldPatchBody = z.object({ name: z.string().min(1) });
const optionBody = z.object({
  name: z.string().min(1),
  color: z.string().max(7).optional(),
  start_date: z.string().max(10).optional(),
  duration_days: z.number().int().positive().max(366).optional(),
});
const viewBody = z.object({
  name: z.string().min(1),
  layout: z.enum(["board", "table"]).optional(),
  group_by: z.number().int().nullable().optional(),
  visible_fields: z.array(z.number().int()).optional(),
});
const itemBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("draft"), title: z.string().min(1), body: z.string().max(65536).optional() }),
  z.object({ type: z.literal("issue"), owner: z.string().min(1), repo: z.string().min(1), number: z.number().int().positive() }),
]);
const itemPatchBody = z.object({ title: z.string().min(1).optional(), body: z.string().max(65536).optional(), archived: z.boolean().optional() });
const valueBody = z.object({ option_id: z.number().int().optional(), text: z.string().max(65536).optional(), number: z.number().optional(), date: z.string().max(10).optional() }).nullable();

export const projectsRouter = new Hono<AppEnv>();

/** The signed-in caller (401 when anonymous) — every project route here acts as a user. */
function me(c: C) {
  const user = callerOf(c);
  if (!user) throw unauthorized();
  return user;
}

/** Loads a project and checks the caller may at least read it (unreadable = 404). */
function load(c: C, id: number, need: "read" | "write" | "admin") {
  const { db } = ctxOf(c);
  const user = me(c);
  const { permission } = projects.needProject(db, user, id, need);
  return { db, user, permission };
}

const projectId = (c: C): number => parseId(c.req.param("id"));
const nestedId = (c: C, key: string): number => parseId(c.req.param(key));

// ---- listing and creating by owner ----

projectsRouter.get("/user/projects", (c) => {
  const user = me(c);
  return c.json(paginate(c, projects.listUserProjects(ctxOf(c).db, user.id)));
});

projectsRouter.post("/user/projects", async (c) => {
  const user = me(c);
  return c.json(projects.createProject(ctxOf(c).db, { kind: "user", id: user.id }, user, await parseBody(c, newProjectBody)), 201);
});

projectsRouter.get("/orgs/:org/projects", (c) => {
  const user = me(c);
  const org = loadOrg(c, c.req.param("org"));
  requireOrgMember(c, org);
  return c.json(paginate(c, projects.listOrgProjects(ctxOf(c).db, org.id)));
});

projectsRouter.post("/orgs/:org/projects", async (c) => {
  const user = me(c);
  const org = loadOrg(c, c.req.param("org"));
  requireOrgMember(c, org);
  return c.json(projects.createProject(ctxOf(c).db, { kind: "org", id: org.id }, user, await parseBody(c, newProjectBody)), 201);
});

projectsRouter.get("/repos/:owner/:repo/projects", (c) => {
  const { repo } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "read");
  return c.json(paginate(c, projects.listRepoProjects(ctxOf(c).db, repo.id)));
});

projectsRouter.post("/repos/:owner/:repo/projects", async (c) => {
  const { repo, user } = requireRepo(c, c.req.param("owner"), c.req.param("repo"), "write");
  if (!user) throw unauthorized();
  return c.json(projects.createProject(ctxOf(c).db, { kind: "repo", id: repo.id }, user, await parseBody(c, newProjectBody)), 201);
});

// ---- one project ----

projectsRouter.get("/projects/:id", (c) => {
  const { db, user } = load(c, projectId(c), "read");
  return c.json(projects.getProject(db, projectId(c), user));
});

projectsRouter.patch("/projects/:id", async (c) => {
  const { db, user } = load(c, projectId(c), "write");
  return c.json(projects.updateProject(db, projectId(c), user, await parseBody(c, projectPatchBody)));
});

projectsRouter.delete("/projects/:id", (c) => {
  const { db } = load(c, projectId(c), "admin");
  projects.deleteProject(db, projectId(c));
  return c.body(null, 204);
});

projectsRouter.post("/projects/:id/close", (c) => {
  const { db, user } = load(c, projectId(c), "write");
  return c.json(projects.closeProject(db, projectId(c), user));
});

projectsRouter.post("/projects/:id/reopen", (c) => {
  const { db, user } = load(c, projectId(c), "write");
  return c.json(projects.reopenProject(db, projectId(c), user));
});

// ---- fields ----

projectsRouter.get("/projects/:id/fields", (c) => {
  const { db, user } = load(c, projectId(c), "read");
  return c.json((projects.getProject(db, projectId(c), user) as projects.ProjectDetail).fields);
});

projectsRouter.post("/projects/:id/fields", async (c) => {
  const { db } = load(c, projectId(c), "write");
  return c.json(projects.createField(db, projectId(c), await parseBody(c, fieldBody)), 201);
});

projectsRouter.patch("/projects/:id/fields/:fid", async (c) => {
  const { db } = load(c, projectId(c), "write");
  return c.json(projects.updateField(db, projectId(c), nestedId(c, "fid"), await parseBody(c, fieldPatchBody)));
});

projectsRouter.delete("/projects/:id/fields/:fid", (c) => {
  const { db } = load(c, projectId(c), "write");
  projects.deleteField(db, projectId(c), nestedId(c, "fid"));
  return c.body(null, 204);
});

// ---- options ----

projectsRouter.post("/projects/:id/fields/:fid/options", async (c) => {
  const { db } = load(c, projectId(c), "write");
  return c.json(projects.createOption(db, projectId(c), nestedId(c, "fid"), await parseBody(c, optionBody)), 201);
});

projectsRouter.patch("/projects/:id/fields/:fid/options/:oid", async (c) => {
  const { db } = load(c, projectId(c), "write");
  return c.json(projects.updateOption(db, projectId(c), nestedId(c, "fid"), nestedId(c, "oid"), await parseBody(c, optionBody.partial())));
});

projectsRouter.delete("/projects/:id/fields/:fid/options/:oid", (c) => {
  const { db } = load(c, projectId(c), "write");
  projects.deleteOption(db, projectId(c), nestedId(c, "fid"), nestedId(c, "oid"));
  return c.body(null, 204);
});

// ---- views ----

projectsRouter.get("/projects/:id/views", (c) => {
  const { db, user } = load(c, projectId(c), "read");
  return c.json((projects.getProject(db, projectId(c), user) as projects.ProjectDetail).views);
});

projectsRouter.post("/projects/:id/views", async (c) => {
  const { db } = load(c, projectId(c), "write");
  return c.json(projects.createView(db, projectId(c), await parseBody(c, viewBody)), 201);
});

projectsRouter.patch("/projects/:id/views/:vid", async (c) => {
  const { db } = load(c, projectId(c), "write");
  return c.json(projects.updateView(db, projectId(c), nestedId(c, "vid"), await parseBody(c, viewBody.partial())));
});

projectsRouter.delete("/projects/:id/views/:vid", (c) => {
  const { db } = load(c, projectId(c), "write");
  projects.deleteView(db, projectId(c), nestedId(c, "vid"));
  return c.body(null, 204);
});

// ---- items ----

projectsRouter.get("/projects/:id/items", (c) => {
  const { db, user } = load(c, projectId(c), "read");
  return c.json(paginate(c, (projects.getProject(db, projectId(c), user) as projects.ProjectDetail).items));
});

projectsRouter.post("/projects/:id/items", async (c) => {
  const { db, user } = load(c, projectId(c), "write");
  const body = await parseBody(c, itemBody);
  if (body.type === "issue") {
    const repo = getRepo(db, body.owner, body.repo);
    if (!repo) throw notFound("Repository not found");
    // You can only card issues from repos you can read.
    if (permissionFor(db, user, repo) === "none") throw forbidden("You cannot read that repository");
    return c.json(projects.addItem(db, projectId(c), user, { type: "issue", repo, number: body.number }), 201);
  }
  return c.json(projects.addItem(db, projectId(c), user, body), 201);
});

projectsRouter.patch("/projects/:id/items/:iid", async (c) => {
  const { db, user } = load(c, projectId(c), "write");
  return c.json(projects.updateItem(db, projectId(c), nestedId(c, "iid"), user, await parseBody(c, itemPatchBody)));
});

projectsRouter.delete("/projects/:id/items/:iid", (c) => {
  const { db, user } = load(c, projectId(c), "write");
  projects.removeItem(db, projectId(c), nestedId(c, "iid"), user);
  return c.body(null, 204);
});

projectsRouter.put("/projects/:id/items/:iid/fields/:fid", async (c) => {
  const { db, user } = load(c, projectId(c), "write");
  return c.json(projects.setFieldValue(db, projectId(c), nestedId(c, "iid"), nestedId(c, "fid"), user, await parseBody(c, valueBody)));
});
