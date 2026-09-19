import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

const USAGE = `bunhub — self-hostable git hosting in one binary

Usage:
  bunhub serve [--port 7070] [--host 0.0.0.0] [--data ./bunhub-data]
  bunhub admin create-user <username> --email <e> --password <p> [--admin]
  bunhub admin create-token <username> [--name ci] [--expires 30d]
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

async function admin(_argv: string[]): Promise<void> {
  throw new Error("admin commands are not implemented yet");
}

async function hook(_argv: string[]): Promise<void> {
  throw new Error("hooks are not implemented yet");
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "serve":
      return serve(rest);
    case "admin":
      return admin(rest);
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
