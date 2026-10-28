import type { Database } from "bun:sqlite";
import * as gb from "../git/browse.ts";
import { git } from "../git/exec.ts";
import { repoDir, type Repo } from "./repos.ts";

/**
 * CODEOWNERS, the happy-path port: `.github/CODEOWNERS`, `CODEOWNERS` or `docs/CODEOWNERS` at a ref,
 * `pattern owner...` lines, last match wins, and owners are `@user`, `@org/team` or bare usernames.
 * Matching covers GitHub's common grammar: leading-`/` anchored, otherwise basename when the pattern
 * has no inner slash, trailing `/` means directory, `*` `**` `?` globs.
 */

export interface CodeownersRule {
  pattern: string;
  owners: string[];
}

const SEARCH_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

/** The file's path and content at a ref, or null when the repo has none. */
export async function readCodeowners(dir: string, ref: string): Promise<{ path: string; content: string } | null> {
  for (const path of SEARCH_PATHS) {
    const res = await git(["show", `${ref}:${path}`], { cwd: dir }).catch(() => null);
    if (res && res.code === 0 && res.stdout.trim()) return { path, content: res.stdout };
  }
  return null;
}

export function parseRules(content: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const pattern = parts[0];
    const owners = parts.slice(1).filter(Boolean);
    if (pattern && owners.length) rules.push({ pattern, owners });
  }
  return rules;
}

/** Pattern → regex with GitHub's anchoring rules. */
function matcherOf(pattern: string): RegExp {
  const dir = pattern.endsWith("/");
  let p = pattern.replace(/\/+$/, "");
  const anchored = p.startsWith("/");
  p = p.replace(/^\//, "");
  const body = p
    .split("**")
    .map((chunk) =>
      chunk
        .split("*")
        .map((piece) => piece.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\?/g, "[^/]"))
        .join("[^/]*"),
    )
    .join(".*");
  const head = anchored ? "" : p.includes("/") ? "(?:.*/)?" : "(?:.*/)?";
  const tail = dir ? "(?:/.*)?$" : "(?:/.*)?$";
  return new RegExp(`^${head}${body}${tail}`);
}

export function matchesPath(rule: CodeownersRule, path: string): boolean {
  return matcherOf(rule.pattern).test(path);
}

/** The last matching rule's owners for a path (GitHub's rule: later lines win). */
export function fileOwners(rules: CodeownersRule[], path: string): string[] {
  let owners: string[] = [];
  for (const rule of rules) if (matchesPath(rule, path)) owners = rule.owners;
  return owners;
}

/** Expands owner tokens (`@user`, `@org/team`, `user`) to usernames; unknown ones are dropped. */
export function resolveOwners(db: Database, owners: string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of owners) {
    const token = raw.replace(/^@/, "");
    if (token.includes("/")) {
      const [slug, teamName] = token.split("/");
      const org = db.query<{ id: string }, [string]>("SELECT id FROM organization WHERE slug = ?").get(String(slug));
      if (!org || !teamName) continue;
      // Teams are keyed by name in Better Auth's tables.
      for (const u of db
        .query<{ displayUsername: string | null; username: string }, [string, string]>(
          "SELECT u.displayUsername, u.username FROM user u JOIN teamMember tm ON tm.userId = u.id JOIN team t ON t.id = tm.teamId WHERE t.organizationId = ? AND t.name = ? COLLATE NOCASE",
        )
        .all(org.id, teamName)) {
        out.add(u.displayUsername || u.username);
      }
    } else {
      const u = db.query<{ displayUsername: string | null; username: string }, [string]>("SELECT displayUsername, username FROM user WHERE username = ? COLLATE NOCASE").get(token);
      if (u) out.add(u.displayUsername || u.username);
    }
  }
  return out;
}

export interface CodeownersReport {
  file: string | null;
  rules: CodeownersRule[];
}

/** Read + parse at a ref (default: the repo's default branch). */
export async function codeownersAt(_db: Database, dataDir: string, repo: Repo, ref?: string): Promise<CodeownersReport> {
  const dir = repoDir(dataDir, repo);
  const at = ref ?? `refs/heads/${repo.default_branch}`;
  const found = await readCodeowners(dir, at);
  return { file: found?.path ?? null, rules: found ? parseRules(found.content) : [] };
}

/**
 * The code-owner gate for merging: every changed path, including both sides of a rename, is grouped
 * by its resolved owner set. Each group needs a standing approval from one of its owners.
 * Returns a rejection message or null.
 */
export async function codeownersGate(
  db: Database,
  dataDir: string,
  repo: Repo,
  baseSha: string,
  headSha: string,
  standingApprovers: Set<string>,
): Promise<string | null> {
  const dir = repoDir(dataDir, repo);
  const found = await readCodeowners(dir, baseSha);
  if (!found) return null;
  const rules = parseRules(found.content);
  if (rules.length === 0) return null;
  const mb = await gb.mergeBase(dir, baseSha, headSha);
  const files = await gb.diffFiles(dir, mb ?? baseSha, headSha);

  const groups = new Map<string, { sample: string; owners: Set<string> }>();
  for (const f of files) {
    const paths = f.status === "renamed" && f.previous_filename ? [f.previous_filename, f.filename] : [f.filename];
    for (const path of paths) {
      const owners = resolveOwners(db, fileOwners(rules, path));
      if (owners.size === 0) continue;
      const key = [...owners].sort().join(",");
      const group = groups.get(key) ?? { sample: path, owners };
      groups.set(key, group);
    }
  }
  const approvers = new Set([...standingApprovers].map((name) => name.toLowerCase()));
  for (const { sample, owners } of groups.values()) {
    if (![...owners].some((o) => approvers.has(o.toLowerCase()))) {
      return `code owners approval required for ${sample} (from ${[...owners].join(", ")})`;
    }
  }
  return null;
}
