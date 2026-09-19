import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** True when running from the `bun build --compile` binary, whose modules live in the virtual `/$bunfs` root. */
export function isCompiled(): boolean {
  return import.meta.path.startsWith("/$bunfs/") || import.meta.path.startsWith("B:/~BUN/");
}

/** The argv that runs `bunhub`: the binary itself when compiled, else bun running src/cli.ts by absolute path. */
export function selfCommand(): string[] {
  return isCompiled() ? [process.execPath] : [process.execPath, resolve(import.meta.dir, "..", "cli.ts")];
}

const shQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** Body of `hooks/pre-receive`: hands stdin (the ref updates) to `bunhub hook pre-receive`. */
export function preReceiveScript(): string {
  return `#!/bin/sh\n# managed by bunhub; rewritten when the server starts pushes\nexec ${[...selfCommand(), "hook", "pre-receive"].map(shQuote).join(" ")}\n`;
}

/** Installs (or refreshes) the pre-receive hook in a bare repo. Cheap when it is already current. */
export async function ensurePreReceiveHook(repoDir: string): Promise<void> {
  const dir = join(repoDir, "hooks");
  const file = join(dir, "pre-receive");
  const script = preReceiveScript();
  const current = await readFile(file, "utf8").catch(() => null);
  if (current === script) return;
  await mkdir(dir, { recursive: true });
  await writeFile(file, script);
  await chmod(file, 0o755);
}
