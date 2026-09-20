// `bun run dev`: the server from source on a free port, plus Vite proxying /api and git paths to it.
import { createServer } from "node:net";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

const port = await freePort();
const api = `http://127.0.0.1:${port}`;
// BUHTIG_DEV makes Better Auth trust any request origin, so Vite on its own port can sign in.
const env = { ...process.env, BUHTIG_API: api, BUHTIG_DEV: "1" };

const server = Bun.spawn(["bun", "src/cli.ts", "serve", "--port", String(port), "--host", "127.0.0.1"], { env, stdio: ["inherit", "inherit", "inherit"] });
const vite = Bun.spawn(["bunx", "--bun", "vite", "--config", "web/vite.config.ts"], { env, stdio: ["inherit", "inherit", "inherit"] });
console.log(`buhtig dev: API on ${api}, UI via Vite (see its URL below)`);

const stop = () => {
  server.kill();
  vite.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await Promise.race([server.exited, vite.exited]);
stop();
