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

export async function makeTempDir(prefix = "buhtig-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

/** Starts an in-process server on port 0 with a fresh temp data dir. `extra` overrides start options (e.g. `web`, `demo`). */
export async function startTestServer(extra: Partial<StartOptions> = {}): Promise<TestServer> {
  const tmp = await makeTempDir();
  const dataDir = join(tmp, "data");
  const server = await startServer({ port: 0, dataDir, ...extra });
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

/** Runs the real git CLI in the isolated env; credential helpers are disabled so nothing reaches a keychain. */
export async function runGit(args: string[], opts: { cwd?: string; env?: Record<string, string>; stdin?: string } = {}): Promise<GitResult> {
  const proc = Bun.spawn(["git", "-c", "credential.helper=", ...args], {
    cwd: opts.cwd,
    env: gitEnv(opts.env),
    stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  return { code, stdout, stderr };
}
