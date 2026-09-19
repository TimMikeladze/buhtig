import { git, spawnGit } from "./exec.ts";

export type GitService = "git-upload-pack" | "git-receive-pack";

export const GIT_SERVICES: readonly GitService[] = ["git-upload-pack", "git-receive-pack"];

export function isGitService(name: string | undefined): name is GitService {
  return GIT_SERVICES.includes(name as GitService);
}

/** A ref command from a receive-pack request: `<old> <new> <ref>`. All-zero ids mean "absent". */
export interface PushCommand {
  old: string;
  new: string;
  ref: string;
}

const ZERO_ID = /^0+$/;
const MAX_COMMAND_BYTES = 1024 * 1024;
const MAX_HEADER_LENGTH = 256;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Highest `version=N` in a Git-Protocol header (`version=2`, `version=2:object-format=sha256`); 0 when absent. */
export function protocolVersion(header: string | null | undefined): number {
  let version = 0;
  for (const part of (header ?? "").split(":")) {
    const m = /^version=(\d+)$/.exec(part);
    if (m) version = Math.max(version, Number(m[1]));
  }
  return version;
}

/** The Git-Protocol value that is safe to hand to git as GIT_PROTOCOL, or null. Receive-pack has no v2, so v2 is dropped there. */
export function protocolEnv(service: GitService, header: string | null | undefined): string | null {
  if (!header || header.length > MAX_HEADER_LENGTH || !/^[\x21-\x7e]+$/.test(header)) return null;
  if (service === "git-receive-pack" && protocolVersion(header) >= 2) return null;
  return header;
}

function pktLine(text: string): Uint8Array {
  return encoder.encode((text.length + 4).toString(16).padStart(4, "0") + text);
}

/** Response body of `info/refs?service=...`. v2 replies start with the capability advertisement itself; v0/v1 get the `# service=` preamble. */
export async function advertiseRefs(service: GitService, repoDir: string, header: string | null, env: Record<string, string> = {}): Promise<Uint8Array> {
  const proto = protocolEnv(service, header);
  const childEnv = proto ? { ...env, GIT_PROTOCOL: proto } : env;
  const proc = spawnGit([service.slice(4), "--stateless-rpc", "--advertise-refs", repoDir], { env: childEnv });
  proc.stdin.end();
  const [out, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${service.slice(4)} --advertise-refs failed (${code}): ${err.trim()}`);
  const body = new Uint8Array(out);
  if (protocolVersion(proto) >= 2) return body;
  const head = [pktLine(`# service=${service}\n`), encoder.encode("0000")];
  const all = new Uint8Array(head[0]!.length + 4 + body.length);
  all.set(head[0]!, 0);
  all.set(head[1]!, head[0]!.length);
  all.set(body, head[0]!.length + 4);
  return all;
}

/** Parses the leading pkt-lines of a receive-pack request. `done` is true once the flush packet ended the command list. */
export function parsePushCommands(buf: Uint8Array): { commands: PushCommand[]; done: boolean } {
  const commands: PushCommand[] = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    const len = parseInt(decoder.decode(buf.subarray(off, off + 4)), 16);
    if (Number.isNaN(len)) return { commands, done: true };
    if (len === 0) return { commands, done: true };
    if (len < 4) {
      off += 4;
      continue;
    }
    if (off + len > buf.length) return { commands, done: false };
    const line = decoder.decode(buf.subarray(off + 4, off + len)).split("\0")[0]!.replace(/\n$/, "");
    const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (refs\/\S+)$/.exec(line);
    if (m) commands.push({ old: m[1]!, new: m[2]!, ref: m[3]! });
    off += len;
  }
  return { commands, done: false };
}

/** Observes the head of a stream without altering it, collecting receive-pack commands. */
class CommandTap {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private finished = false;
  commands: PushCommand[] = [];

  feed(chunk: Uint8Array): void {
    if (this.finished) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
    const joined = new Uint8Array(this.size);
    let at = 0;
    for (const c of this.chunks) {
      joined.set(c, at);
      at += c.length;
    }
    const { commands, done } = parsePushCommands(joined);
    if (done || this.size > MAX_COMMAND_BYTES) {
      this.commands = commands;
      this.finished = true;
      this.chunks = [];
    }
  }
}

export interface RpcOptions {
  service: GitService;
  repoDir: string;
  /** Request body as sent (possibly gzip-compressed). */
  body: ReadableStream<Uint8Array> | null;
  gzip: boolean;
  protocolHeader: string | null;
  /** Extra env for git (server URL and internal secret for hooks). */
  env: Record<string, string>;
  /** Called after git exited successfully and the response was fully streamed, with the ref changes that took effect. */
  onPush?: (updates: { ref: string; old: string | null; new: string | null }[]) => Promise<void>;
}

/** The ref updates from `commands` that are visible in the repo now (a rejected or failed update is left out). */
async function appliedUpdates(repoDir: string, commands: PushCommand[]) {
  const applied: { ref: string; old: string | null; new: string | null }[] = [];
  for (const cmd of commands) {
    const res = await git(["rev-parse", "--verify", "--quiet", cmd.ref], { cwd: repoDir });
    const current = res.code === 0 ? res.stdout.trim() : null;
    const wanted = ZERO_ID.test(cmd.new) ? null : cmd.new;
    if (current !== wanted) continue;
    applied.push({ ref: cmd.ref, old: ZERO_ID.test(cmd.old) ? null : cmd.old, new: wanted });
  }
  return applied;
}

/**
 * Runs `git <service> --stateless-rpc` with the request body streamed to its stdin and its stdout streamed back.
 * The returned stream closes only after post-push bookkeeping is done, so a client that sees the push finish
 * can rely on it being recorded.
 */
export function runRpc(opts: RpcOptions): ReadableStream<Uint8Array> {
  const sub = opts.service.slice(4);
  const proto = protocolEnv(opts.service, opts.protocolHeader);
  const proc = spawnGit([sub, "--stateless-rpc", opts.repoDir], { env: proto ? { ...opts.env, GIT_PROTOCOL: proto } : opts.env });
  const tap = new CommandTap();
  const isPush = opts.service === "git-receive-pack";

  let input = opts.body;
  if (input && opts.gzip) input = input.pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);

  const feed = (async () => {
    try {
      if (input) {
        for await (const chunk of input) {
          if (isPush) tap.feed(chunk);
          proc.stdin.write(chunk);
          await proc.stdin.flush();
        }
      }
    } catch {
      // git may exit (or the client vanish) before the body is consumed; the exit code tells the story.
    } finally {
      try {
        await proc.stdin.end();
      } catch {
        // already closed
      }
    }
  })();
  const stderr = new Response(proc.stderr).text();

  const reader = proc.stdout.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) {
          controller.enqueue(value);
          return;
        }
        const [code] = await Promise.all([proc.exited, feed]);
        const err = (await stderr).trim();
        if (code !== 0) {
          console.error(`git ${sub} exited ${code}: ${err}`);
        } else if (isPush && opts.onPush) {
          await opts.onPush(await appliedUpdates(opts.repoDir, tap.commands));
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      proc.kill();
    },
  });
}
