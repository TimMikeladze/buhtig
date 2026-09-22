import { git, repoPath } from "../git/exec.ts";
import { createRepo, getRepo, permissionFor, type Repo } from "./repos.ts";
import { indexRepoCode } from "./search-index.ts";
import { createOrg, setMember, type Org } from "./orgs.ts";
import { createTeam, addTeamMember, grantTeamRepo } from "./teams.ts";
import { createUser, type User } from "./users.ts";
import { closePull, createPull, createReview } from "./pulls.ts";
import { createComment, createIssue, createLabel, type Actor } from "./issues.ts";
import { createProtection } from "./protections.ts";
import { createWebhook, buildPayload } from "./webhooks.ts";
import { appendLogs, listJobs, listRuns, recordRun, type JobRow } from "./runs.ts";
import { finishJob } from "./runners.ts";
import { repoScope, setSecret, setVariable } from "./secrets.ts";
import type { AppContext } from "../server.ts";

export interface DemoData {
  demo: User;
  acme: Org;
  hello: Repo;
}

/** A directory tree of text files: a string is a file's content, an object a subdirectory. */
interface Tree {
  [name: string]: string | Tree;
}

/** Runs git in a bare repo and returns its trimmed stdout; a failure throws so a broken seed never goes unnoticed. */
async function must(dir: string, args: string[], opts: { stdin?: string; env?: Record<string, string> } = {}): Promise<string> {
  const r = await git(args, { cwd: dir, ...opts });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

async function writeTree(dir: string, tree: Tree): Promise<string> {
  const lines: string[] = [];
  for (const [name, entry] of Object.entries(tree)) {
    if (typeof entry === "string") lines.push(`100644 blob ${await must(dir, ["hash-object", "-w", "--stdin"], { stdin: entry })}\t${name}`);
    else lines.push(`040000 tree ${await writeTree(dir, entry)}\t${name}`);
  }
  return must(dir, ["mktree"], { stdin: lines.join("\n") + "\n" });
}

/** Writes a commit for `tree` on top of `parent` (a full snapshot, not a diff) with a fixed date so the history reads the same every run. */
async function commit(dir: string, tree: Tree, message: string, date: string, parent?: string): Promise<string> {
  const env = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return must(dir, ["commit-tree", await writeTree(dir, tree), ...(parent ? ["-p", parent] : []), "-m", message], { env });
}

const README = (extra: string) => `# hello

A tiny greeting library, the demo repository for buhtig.
${extra}`;

const USAGE = `
## Usage

\`\`\`ts
import { greet } from "./src/utils";

console.log(greet("buhtig"));
\`\`\`

## Features

- Greets people by name
- Ships a version constant
- Recieves no configuration

| Command | What it does |
| --- | --- |
| \`bun run src/main.ts\` | Prints a greeting |
`;

const CI_WORKFLOW = `name: CI
on:
  push:
    branches: [main]
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        bun: ["1.1", "1.2"]
    steps:
      - run: bun install
      - run: bun test
  publish:
    needs: [test]
    runs-on: ubuntu-latest
    steps:
      - run: bun run build
      - run: echo "published \${{ vars.PACKAGE_NAME }}"
`;

const MAIN_V1 = `console.log("Hello, buhtig!");\n`;
const MAIN_V2 = `import { greet } from "./utils";\n\nconsole.log(greet("buhtig"));\n`;
const UTILS = `export function greet(name: string): string {\n  return \`Hello, \${name}!\`;\n}\n`;
const VERSION = `export const version = "0.1.0";\n`;
const PKG = `{\n  "name": "hello",\n  "version": "0.1.0",\n  "type": "module"\n}\n`;
const GREETING = `import { greet } from "./utils";\n\nexport function greeting(name: string, excited = false): string {\n  const line = greet(name);\n  return excited ? line.toUpperCase() : line;\n}\n`;
const MAIN_V3 = `import { greeting } from "./greeting";\n\nconsole.log(greeting("buhtig", true));\n`;

/** Builds acme/hello's history with plumbing: four commits on main, a tagged release, and two topic branches. */
async function seedHistory(dir: string): Promise<void> {
  const c1Tree: Tree = { "README.md": README(""), src: { "main.ts": MAIN_V1 } };
  const c1 = await commit(dir, c1Tree, "Initial commit", "2025-01-06T10:00:00Z");
  const c2Tree: Tree = { "README.md": README(""), src: { "main.ts": MAIN_V2, "utils.ts": UTILS } };
  const c2 = await commit(dir, c2Tree, "Add a greet helper", "2025-01-08T14:20:00Z", c1);
  const c3Tree: Tree = {
    "README.md": README(""),
    "package.json": PKG,
    ".github": { workflows: { "ci.yml": CI_WORKFLOW } },
    src: { "main.ts": MAIN_V2, "utils.ts": UTILS, lib: { "version.ts": VERSION } },
  };
  const c3 = await commit(dir, c3Tree, "Add package.json and a version constant", "2025-01-10T09:05:00Z", c2);
  const c4Tree: Tree = { ...c3Tree, "README.md": README(USAGE) };
  const c4 = await commit(dir, c4Tree, "Document usage in the README", "2025-01-13T16:45:00Z", c3);
  await must(dir, ["update-ref", "refs/heads/main", c4]);
  await must(dir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  await must(dir, ["tag", "-a", "v0.1.0", "-m", "First release", c3], { env: { GIT_COMMITTER_DATE: "2025-01-10T09:30:00Z" } });

  const g1Tree: Tree = { ...c4Tree, src: { ...(c4Tree.src as Tree), "greeting.ts": GREETING } };
  const g1 = await commit(dir, g1Tree, "Add an excited greeting", "2025-01-14T11:00:00Z", c4);
  const g2Tree: Tree = { ...g1Tree, src: { ...(g1Tree.src as Tree), "main.ts": MAIN_V3 } };
  const g2 = await commit(dir, g2Tree, "Use the greeting in main", "2025-01-14T11:40:00Z", g1);
  await must(dir, ["update-ref", "refs/heads/feature/greeting", g2]);

  const typoTree: Tree = { ...c4Tree, "README.md": README(USAGE.replace("Recieves", "Receives")) };
  const typo = await commit(dir, typoTree, "Fix a typo in the README", "2025-01-15T08:30:00Z", c4);
  await must(dir, ["update-ref", "refs/heads/fix/typo", typo]);
}

/**
 * Seeds `buhtig demo`: users demo (admin), ana and ben; org acme with a team; public acme/hello with history, branches,
 * a tag, labels, an issue, two pull requests, branch protection and a webhook with one delivery; private demo/notes.
 * Goes through the services and git plumbing only; the webhook points at a name that can't resolve and its delivery is
 * recorded, not sent, so nothing leaves the machine.
 */
export async function seedDemo(ctx: AppContext): Promise<DemoData> {
  const { db, dataDir, auth } = ctx;
  const demo = await createUser(auth, db, { username: "demo", email: "demo@example.com", password: "demo-password", isAdmin: true });
  const ana = await createUser(auth, db, { username: "ana", email: "ana@example.com", password: "demo-password" });
  const ben = await createUser(auth, db, { username: "ben", email: "ben@example.com", password: "demo-password" });

  const acme = createOrg(db, demo, { name: "acme", description: "Acme Corp, makers of everything" });
  setMember(db, acme, "ana", "member");
  setMember(db, acme, "ben", "member");
  const devs = createTeam(db, acme, { name: "developers", description: "Everyone who writes code" });
  await addTeamMember(db, devs, "ana");
  await addTeamMember(db, devs, "ben");

  const hello = await createRepo(db, dataDir, { kind: "org", id: acme.id, name: acme.name }, { name: "hello", description: "A tiny greeting library", visibility: "public" });
  grantTeamRepo(db, devs, acme, hello, "write");
  await createRepo(db, dataDir, { kind: "user", id: demo.id, name: demo.username }, { name: "notes", description: "Private scratch notes", visibility: "private" });
  await seedHistory(repoPath(dataDir, hello.owner, hello.name));

  const actor = (user: User): Actor => ({ user, permission: permissionFor(db, user, hello) });
  const [asDemo, asAna, asBen] = [actor(demo), actor(ana), actor(ben)] as const;

  createLabel(db, hello, asDemo, { name: "bug", color: "d23b30", description: "Something isn't working" });
  createLabel(db, hello, asDemo, { name: "enhancement", color: "3b82f6", description: "New feature or request" });
  createLabel(db, hello, asDemo, { name: "docs", color: "b45309", description: "Documentation" });

  const issue = createIssue(db, hello, asBen, {
    title: "Greeting should support an excited mode",
    body: "It would be nice to shout. `greet()` only ever speaks in a normal voice.\n\n- [ ] add an option\n- [ ] use it from `main.ts`",
    labels: ["enhancement"],
    assignees: ["ana"],
  });
  createComment(db, hello, asAna, issue.number, "I'll take this: there's a branch, `feature/greeting`, that adds it.");
  createComment(db, hello, asDemo, issue.number, "Great, open a pull request when it's ready.");

  createProtection(db, hello.id, { pattern: "main", required_approvals: 1, block_force_push: true, block_deletion: true });

  const merge = await createPull(db, dataDir, hello, asAna, {
    title: "Add an excited greeting",
    body: "Adds `greeting()` with an `excited` option and uses it from `main.ts`.\n\nCloses #1.",
    head: "feature/greeting",
    base: "main",
  });
  await createReview(db, dataDir, hello, asDemo, merge.number, { event: "APPROVE", body: "Looks good to me." });

  const closed = await createPull(db, dataDir, hello, asBen, {
    title: "Fix a typo in the README",
    body: "\"Recieves\" is not a word.",
    head: "fix/typo",
    base: "main",
  });
  await closePull(db, dataDir, hello, asDemo, closed.number);

  // Created last so none of the events above dispatch to it.
  const hook = await createWebhook(db, hello.id, { url: "http://hooks.demo.invalid/buhtig", secret: "demo-secret", events: ["push", "pull_request"] });
  const sample = JSON.stringify(buildPayload({ type: "pull_request", action: "opened", repo: hello, sender: ana, payload: { number: merge.number, pull_request: { number: merge.number, title: merge.title } } }));
  const delivery = db
    .query<{ id: number }, [number, string, string, string, string]>(
      "INSERT INTO webhook_deliveries (hook_id, guid, event, action, payload, status, completed_at) VALUES (?, ?, ?, ?, ?, 'success', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING id",
    )
    .get(hook.id, crypto.randomUUID(), "pull_request", "opened", sample) as { id: number };
  db.query("INSERT INTO webhook_attempts (delivery_id, attempt, request_headers, status_code, response_snippet, duration_ms) VALUES (?, 1, ?, 200, 'ok', 42)").run(
    delivery.id,
    JSON.stringify({ "content-type": "application/json", "user-agent": "buhtig-webhook", "x-buhtig-event": "pull_request" }),
  );

  await seedActions(ctx, hello, demo);
  // The demo writes refs directly, so the push listener never fires: index the code here.
  for (const repo of [hello, getRepo(db, "demo", "notes")]) if (repo) await indexRepoCode(db, dataDir, repo);
  return { demo, acme, hello };
}

const TEST_LOG = [
  "##[group]buhtig runner: acme/hello CI / test",
  "commit on refs/heads/main, attempt 1",
  "##[endgroup]",
  "bun install v1.2.0",
  "+ typescript@5.9.2",
  "3 packages installed [412.00ms]",
  "bun test v1.2.0",
  "src/utils.test.ts:",
  "(pass) greet > says hello to a name [1.20ms]",
  "(pass) greet > handles an empty name [0.40ms]",
  " 2 pass",
  " 0 fail",
];

/**
 * A run the demo can show without a runner: recorded through the same path a push takes, then
 * resolved as if a runner had taken it. The last job fails, because a CI page where everything is
 * green shows you nothing about how failure reads.
 */
async function seedActions(ctx: AppContext, hello: Repo, demo: User): Promise<void> {
  setVariable(ctx.db, repoScope(hello), "PACKAGE_NAME", "hello");
  setSecret(ctx.db, repoScope(hello), "NPM_TOKEN", "npm_demo_not_a_real_token");

  const head = await must(repoPath(ctx.dataDir, hello.owner, hello.name), ["rev-parse", "refs/heads/main"]);
  await recordRun(ctx, {
    repo: hello,
    event: "push",
    ref: "refs/heads/main",
    sha: head,
    actorId: demo.id,
    payload: { ref: "refs/heads/main", after: head },
  });

  // The pull requests opened above queued runs of their own; the demo has no runner, so every run
  // here is resolved by hand. The newest one fails, because a CI page where everything is green
  // shows you nothing about how failure reads.
  const runs = listRuns(ctx.db, hello.id, {}, 20);
  for (const [index, run] of runs.entries()) {
    for (const job of listJobs(ctx.db, run.id)) resolveJob(ctx, job, index === 0 && job.job_key === "publish");
  }
}

function resolveJob(ctx: AppContext, job: JobRow, failing: boolean): void {
  {
    ctx.db.query("UPDATE workflow_jobs SET runner_name = 'demo-runner', started_at = created_at WHERE id = ?").run(job.id);
    appendLogs(
      ctx.db,
      job.id,
      failing
        ? [
            { line: "##[group]buhtig runner: acme/hello CI / publish" },
            { line: "##[endgroup]" },
            { line: "$ bun run build" },
            { line: "build complete in 1.2s" },
            { line: "$ echo published hello" },
            { line: "published hello" },
            { line: "error: NPM_TOKEN is ***, but the registry refused it", stream: "stderr" },
            { line: "##[error]Process completed with exit code 1", stream: "stderr" },
          ]
        : TEST_LOG.map((line) => ({ line })),
    );
    finishJob(ctx.db, job.id, {
      conclusion: failing ? "failure" : "success",
      steps: failing
        ? [
            { id: "0", name: "Run bun run build", outcome: "success", conclusion: "success" },
            { id: "1", name: "Run echo published", outcome: "failure", conclusion: "failure" },
          ]
        : [
            { id: "0", name: "Run bun install", outcome: "success", conclusion: "success" },
            { id: "1", name: "Run bun test", outcome: "success", conclusion: "success" },
          ],
      error: failing ? "the publish step exited 1" : undefined,
    });
  }
}
