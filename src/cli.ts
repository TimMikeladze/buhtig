import { parseArgs } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAdmin } from "./admin.ts";
import { loadConfig } from "./config.ts";
import { runPreReceive } from "./hook.ts";
import { startServer, type RunningServer } from "./server.ts";
import { seedDemo } from "./services/demo.ts";

const USAGE = `bunhub — self-hostable git hosting in one binary

Usage:
  bunhub serve [--port 7070] [--host 0.0.0.0] [--data ./bunhub-data]
  bunhub admin create-user <username> --email <e> --password <p> [--admin] [--data <dir>]
  bunhub admin create-token <username> [--name ci] [--expires 30d] [--data <dir>]
  bunhub demo [--port 7070]                      (seeded sample data on 127.0.0.1, signed in as "demo")
  bunhub hook pre-receive        (internal: run by git)
`;

async function serve(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { port: { type: "string" }, host: { type: "string" }, data: { type: "string" } },
  });
  const config = loadConfig(values);
  const server = await startServer(config);
  console.log(`bunhub listening on ${server.url} (data: ${config.dataDir})`);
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
  const dataDir = mkdtempSync(join(tmpdir(), "bunhub-demo-"));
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
  console.log(`bunhub demo on ${running.url}: seeded sample data in ${dataDir}, page loads are signed in as "demo".`);
  console.log("This is a demo: the data is deleted when it stops. Ctrl-C to stop.");
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "serve":
      return serve(rest);
    case "admin":
      return runAdmin(rest);
    case "demo":
      return demo(rest);
    case "hook":
      return hook(rest);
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
  console.error(`bunhub: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
