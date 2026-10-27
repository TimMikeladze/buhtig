import { expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readConfinedText } from "../src/actions/files.ts";
import { makeTempDir } from "./helpers.ts";

test("confined files reject parent and file symlinks while allowing nested regular files", async () => {
  const tmp = await makeTempDir("buhtig-confined-");
  try {
    const root = join(tmp, "root");
    await mkdir(join(root, "nested"), { recursive: true });
    await writeFile(join(root, "nested/file"), "safe");
    await writeFile(join(tmp, "outside"), "synthetic outside content");
    await symlink(join(tmp, "outside"), join(root, "file-link"));
    await symlink(tmp, join(root, "parent-link"));
    expect(await readConfinedText(root, "nested/file", 4)).toBe("safe");
    expect(await readConfinedText(await realpath(root), "nested/file", 4)).toBe("safe");
    await expect(readConfinedText(root, "file-link", 100)).rejects.toThrow();
    await expect(readConfinedText(root, "parent-link/outside", 100)).rejects.toThrow();
    await expect(readConfinedText(root, "../outside", 100)).rejects.toThrow(/escape/);
    await expect(readConfinedText(root, "nested", 100)).rejects.toThrow(/regular file/);
    await expect(readConfinedText(root, "nested/file", 3)).rejects.toThrow(/byte limit/);
    await expect(readConfinedText(root, "missing", 100)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test("confined reads reject a FIFO without waiting for a writer", async () => {
  const root = await makeTempDir("buhtig-confined-fifo-");
  try {
    const created = Bun.spawnSync(["mkfifo", join(root, "channel")]);
    expect(created.exitCode).toBe(0);
    await expect(readConfinedText(root, "channel", 100)).rejects.toThrow(/regular file/);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 2000);
