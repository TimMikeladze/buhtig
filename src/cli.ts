import { parseArgs } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAdmin } from "./admin.ts";
import { loadConfig } from "./config.ts";
import { runPreReceive } from "./hook.ts";
import { runActionsCli } from "./actions/cli.ts";
import { runMirror } from "./mirror-cli.ts";
import { runSearch } from "./search-cli.ts";
import { runRunner } from "./runner-cli.ts";
import { resolveGhToken } from "./gh/client.ts";
import { startGhServer } from "./gh/server.ts";
import { startServer, type RunningServer } from "./server.ts";
import { seedDemo } from "./services/demo.ts";
import { VERSION } from "./version.ts";

const USAGE = `buhtig — self-hostable git hosting in one binary

Usage:
  buhtig serve [--port 7070] [--host 0.0.0.0] [--data ./buhtig-data]
  buhtig gh [--port 7070] [--token <gh-token>]          (GitHub client: the UI served live
                                                          from api.github.com; token also from
                                                          $GH_TOKEN/$GITHUB_TOKEN or gh auth)
  buhtig admin <command>                         (create-user, create-token, set-password,
                                                  set-admin, set-banned, list-users,
                                                  delete-user, backup; run "buhtig admin")
  buhtig mirror <command>                        (add, list, sync, remove; run "buhtig mirror")
  buhtig search <command>                        (reindex, stats; run "buhtig search")
  buhtig actions <command>                       (list, validate, run; run "buhtig actions")
  buhtig runner --url … --token …                (run queued Actions jobs; run "buhtig runner --help")
  buhtig demo [--port 7070]                      (seeded sample data on 127.0.0.1, signed in as "demo")
  buhtig hook pre-receive        (internal: run by git)
  buhtig --version
`;

async function serve(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { port: { type: "string" }, host: { type: "string" }, data: { type: "string" } },
  });
  const config = loadConfig(values);
  const server = await startServer(config);
  console.log(`buhtig listening on ${server.url} (data: ${config.dataDir})`);
  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function hook(argv: string[]): Promise<void> {
  if (argv[0] === "pre-receive") return runPreReceive();
  console.error(`unknown hook: ${argv[0] ?? ""}`);
  process.exit(2);
}

async function demo(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { port: { type: "string" } } });
  const config = loadConfig({ port: values.port }, process.env);
  // The demo's sample webhook points at a name that cannot resolve; the SSRF guard would reject it.
  Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
  const dataDir = mkdtempSync(join(tmpdir(), "buhtig-demo-"));
  const cleanup = () => rmSync(dataDir, { recursive: true, force: true });
  process.on("exit", cleanup);

  let server: RunningServer | undefined;
  // The port opens before seeding finishes; requests wait for the seed, so a
  // page loaded straight away never sees an empty repo.
  let seeded!: () => void;
  const ready = new Promise<void>((resolve) => (seeded = resolve));
  try {
    // Loopback only: demo mode signs every page load in as an admin.
    server = await startServer({ dataDir, port: config.port, portExplicit: config.portExplicit, host: "127.0.0.1", demo: true, ready });
    await seedDemo(server.ctx);
    seeded();
  } catch (err) {
    await server?.stop();
    throw err;
  }

  const running = server;
  const shutdown = () => {
    void running.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  console.log(`buhtig demo on ${running.url}: seeded sample data in ${dataDir}, page loads are signed in as "demo".`);
  console.log("This is a demo: the data is deleted when it stops. Ctrl-C to stop.");
}

async function ghMode(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { port: { type: "string" }, host: { type: "string" }, token: { type: "string" } } });
  const port = values.port ? Number(values.port) : undefined;
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) throw new Error(`invalid port: ${values.port}`);
  const token = await resolveGhToken(values.token);
  const server = await startGhServer({ port, host: values.host, token });
  console.log(`buhtig gh on ${server.url}: your GitHub repos, issues and pull requests as ${server.login}, no sign-in.`);
  console.log("Ctrl-C to stop.");
  const shutdown = () => {
    void server.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "serve":
      return serve(rest);
    case "gh":
      return ghMode(rest);
    case "admin":
      return runAdmin(rest);
    case "mirror":
      return runMirror(rest);
    case "search":
      return runSearch(rest);
    case "actions":
      return runActionsCli(rest);
    case "runner":
      return runRunner(rest);
    case "demo":
      return demo(rest);
    case "hook":
      return hook(rest);
    case "--version":
    case "-v":
      console.log(VERSION);
      return;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return;
    default:
      console.error(`unknown command: ${cmd}\n\n${USAGE}`);
      process.exit(2);
  }
}

main(Bun.argv.slice(2)).catch((err) => {
  console.error(`buhtig: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
