import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnv, type GitResult } from "../src/git/exec.ts";
import { startServer, type RunningServer, type StartOptions } from "../src/server.ts";

export interface TestServer extends RunningServer {
  /** Temp dir holding the data dir and scratch clones. */
  tmp: string;
  dataDir: string;
  /** Fetch against the server, path relative to its base URL. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Stops the server and removes the temp dir. */
  cleanup(): Promise<void>;
}

// Tests talk to receivers on 127.0.0.1 and must not have their own logs in the output.
Bun.env.BUHTIG_ALLOW_PRIVATE_WEBHOOKS = "1";
Bun.env.BUHTIG_LOG = "none";

export async function makeTempDir(prefix = "buhtig-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

/** Starts an in-process server on port 0 with a fresh temp data dir. `extra` overrides start options (e.g. `web`, `demo`). */
export async function startTestServer(extra: Partial<StartOptions> = {}): Promise<TestServer> {
  const tmp = await makeTempDir();
  const dataDir = join(tmp, "data");
  const server = await startServer({ port: 0, dataDir, rateLimit: false, ...extra });
  return {
    ...server,
    tmp,
    dataDir,
    fetch: (path, init) => fetch(server.url + path, init),
    async cleanup() {
      await server.stop();
      await rm(tmp, { recursive: true, force: true });
    },
  };
}

/** Signs in through Better Auth and returns the session cookie (`name=value`), ready for a `cookie` header. */
export async function signIn(srv: TestServer, username: string, password: string): Promise<string> {
  const res = await srv.fetch("/api/auth/sign-in/username", {
    method: "POST",
    headers: { "content-type": "application/json", origin: srv.url },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) throw new Error(`sign-in failed for ${username}: ${res.status} ${await res.text()}`);
  const cookie = res.headers.get("set-cookie");
  if (!cookie) throw new Error("sign-in set no cookie");
  return cookie.split(";")[0] as string;
}

/** Runs the real git CLI in the isolated env; credential helpers are disabled so nothing reaches a keychain. */
export async function runGit(args: string[], opts: { cwd?: string; env?: Record<string, string>; stdin?: string } = {}): Promise<GitResult> {
  const proc = Bun.spawn(["git", "-c", "credential.helper=", ...args], {
    cwd: opts.cwd,
    env: gitEnv(opts.env, true),
    stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  return { code, stdout, stderr };
}
