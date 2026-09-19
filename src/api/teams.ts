import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../server.ts";
import { getRepo } from "../services/repos.ts";
import * as teams from "../services/teams.ts";
import { ctxOf, loadOrg, loadTeam, requireOrgMember, requireOrgOwner } from "./access.ts";
import { notFound, parseBody } from "./errors.ts";
import { paginate } from "./paginate.ts";

const createTeamBody = z.object({ name: z.string().min(1).max(60), description: z.string().max(500).optional() });
const updateTeamBody = z.object({ name: z.string().min(1).max(60).optional(), description: z.string().max(500).optional() });
const grantBody = z.object({ permission: z.enum(["read", "write", "admin"]).optional().default("read") });

export const teamsRouter = new Hono<AppEnv>();

teamsRouter.get("/orgs/:org/teams", (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgMember(c, org);
  return c.json(paginate(c, teams.listTeams(ctxOf(c).db, org.id)));
});

teamsRouter.post("/orgs/:org/teams", async (c) => {
  const org = loadOrg(c, c.req.param("org"));
  requireOrgOwner(c, org);
  const body = await parseBody(c, createTeamBody);
  return c.json(teams.createTeam(ctxOf(c).db, org, body), 201);
});

teamsRouter.get("/teams/:id", (c) => c.json(loadTeam(c, c.req.param("id"), "member").team));

teamsRouter.patch("/teams/:id", async (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "owner");
  const body = await parseBody(c, updateTeamBody);
  return c.json(teams.updateTeam(ctxOf(c).db, team, body));
});

teamsRouter.delete("/teams/:id", (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "owner");
  teams.deleteTeam(ctxOf(c).db, team);
  return c.body(null, 204);
});

teamsRouter.get("/teams/:id/members", (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "member");
  return c.json(paginate(c, teams.listTeamMembers(ctxOf(c).db, team.id)));
});

teamsRouter.put("/teams/:id/members/:username", (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "owner");
  return c.json(teams.addTeamMember(ctxOf(c).db, team, c.req.param("username")));
});

teamsRouter.delete("/teams/:id/members/:username", (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "owner");
  teams.removeTeamMember(ctxOf(c).db, team, c.req.param("username"));
  return c.body(null, 204);
});

teamsRouter.get("/teams/:id/repos", (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "member");
  return c.json(paginate(c, teams.listTeamRepos(ctxOf(c).db, team.id)));
});

teamsRouter.put("/teams/:id/repos/:owner/:repo", async (c) => {
  const { team, org } = loadTeam(c, c.req.param("id"), "owner");
  const body = await parseBody(c, grantBody);
  const { db } = ctxOf(c);
  const repo = getRepo(db, c.req.param("owner"), c.req.param("repo"));
  if (!repo) throw notFound("Repository not found");
  return c.json(teams.grantTeamRepo(db, team, org, repo, body.permission));
});

teamsRouter.delete("/teams/:id/repos/:owner/:repo", (c) => {
  const { team } = loadTeam(c, c.req.param("id"), "owner");
  const { db } = ctxOf(c);
  const repo = getRepo(db, c.req.param("owner"), c.req.param("repo"));
  if (!repo) throw notFound("Repository not found");
  teams.revokeTeamRepo(db, team, repo);
  return c.body(null, 204);
});
