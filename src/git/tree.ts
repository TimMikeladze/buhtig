import { spawnGit } from "./exec.ts";

const MAX_ENTRY_CHARACTERS = 65536;

export interface TreeEntry {
  mode: string;
  type: string;
  sha: string;
  size: number | null;
  path: string;
}

/** Stream NUL-delimited metadata, discarding oversized names until their next record boundary. */
export async function* treeEntries(dir: string, commit: string, options: { recursive?: boolean; paths?: string[] } = {}): AsyncGenerator<TreeEntry> {
  const proc = spawnGit(["ls-tree", ...(options.recursive ? ["-r"] : []), "-l", "-z", "--full-name", commit, "--", ...(options.paths ?? [])], { cwd: dir });
  const stderr = proc.stderr.text();
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let discarded = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf("\0", start);
        const fragment = chunk.slice(start, end < 0 ? chunk.length : end);
        if (!discarded) {
          if (pending.length + fragment.length > MAX_ENTRY_CHARACTERS) {
            pending = "";
            discarded = true;
          } else pending += fragment;
        }
        if (end < 0) break;
        if (!discarded) {
          const match = /^(\d+) (blob|tree|commit) ([0-9a-f]{40,64}) +(\d+|-)\t([\s\S]+)$/.exec(pending);
          if (match) yield { mode: match[1]!, type: match[2]!, sha: match[3]!, size: match[4] === "-" ? null : Number(match[4]), path: match[5]! };
        }
        pending = "";
        discarded = false;
        start = end + 1;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    proc.kill();
    await Promise.all([proc.exited, stderr]);
  }
}
