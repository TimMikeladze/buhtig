import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

interface CookieProbe {
  proxy?: boolean;
  production?: boolean;
  dev?: boolean;
  demo?: boolean;
}

async function probe(options: CookieProbe): Promise<{ status: number; secure: boolean; sessionStatus: number; username?: string }> {
  const serverModule = fileURLToPath(new URL("../src/server.ts", import.meta.url));
  const usersModule = fileURLToPath(new URL("../src/services/users.ts", import.meta.url));
  const source = `
    import { startServer } from ${JSON.stringify(serverModule)};
    import { createUser } from ${JSON.stringify(usersModule)};
    import { mkdtemp, rm } from "node:fs/promises";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    const dataDir = await mkdtemp(join(tmpdir(), "buhtig-cookie-security-"));
    let server;
    try {
      server = await startServer({ port: 0, host: "127.0.0.1", dataDir, rateLimit: false, dev: ${!!options.dev}, demo: ${!!options.demo} });
      await createUser(server.ctx.auth, server.ctx.db, { username: "cookieuser", email: "cookie@example.test", password: "synthetic-cookie-password" });
      const headers = { "content-type": "application/json", origin: ${JSON.stringify(options.dev || options.demo ? "http://localhost:5173" : options.proxy ? "https://git.example.test" : null)} ?? server.url };
      if (${!!options.proxy}) Object.assign(headers, { "x-forwarded-host": "git.example.test", "x-forwarded-proto": "https" });
      const login = await fetch(server.url + "/api/auth/sign-in/username", { method: "POST", headers, body: JSON.stringify({ username: "cookieuser", password: "synthetic-cookie-password" }) });
      const cookie = login.headers.get("set-cookie") ?? "";
      await login.text();
      const session = await fetch(server.url + "/api/v1/user", { headers: { ...headers, cookie: cookie.split(";")[0] } });
      const body = await session.json();
      console.log(JSON.stringify({ status: login.status, secure: /(?:^|;)\\s*Secure(?:;|$)/i.test(cookie), sessionStatus: session.status, username: body.username }));
    } finally {
      if (server) await server.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  `;
  const child = Bun.spawn([process.execPath, "--eval", source], {
    env: {
      PATH: Bun.env.PATH ?? "/usr/bin:/bin",
      BUHTIG_LOG: "none",
      BUHTIG_ACTIONS: "off",
      BUHTIG_MIRRORS: "off",
      BUHTIG_FEDERATION: "off",
      BUHTIG_TRUST_PROXY: options.proxy ? "1" : "0",
      ...(options.production ? { NODE_ENV: "production" } : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  if (code !== 0) throw new Error(`Cookie probe failed (${code}): ${stderr}`);
  return JSON.parse(stdout.trim());
}

test("trusted HTTPS proxy secures sessions without NODE_ENV", async () => {
  expect(await probe({ proxy: true })).toEqual({ status: 200, secure: true, sessionStatus: 200, username: "cookieuser" });
});

test("production sessions carry Secure", async () => {
  expect(await probe({ production: true })).toEqual({ status: 200, secure: true, sessionStatus: 200, username: "cookieuser" });
});

test("local HTTP sign-in works without secure cookies", async () => {
  expect(await probe({})).toEqual({ status: 200, secure: false, sessionStatus: 200, username: "cookieuser" });
});

test("development keeps HTTP sessions usable with production proxy settings", async () => {
  expect(await probe({ dev: true, production: true, proxy: true })).toEqual({ status: 200, secure: false, sessionStatus: 200, username: "cookieuser" });
});

test("demo keeps HTTP sessions usable with production proxy settings", async () => {
  expect(await probe({ demo: true, production: true, proxy: true })).toEqual({ status: 200, secure: false, sessionStatus: 200, username: "cookieuser" });
});
