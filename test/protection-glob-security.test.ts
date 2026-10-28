import { expect, test } from "bun:test";

test("adversarial branch globs finish without backtracking across repeated stars", async () => {
  const module = new URL("../src/services/protections.ts", import.meta.url).href;
  const helpers = new URL("./helpers.ts", import.meta.url).href;
  const users = new URL("../src/services/users.ts", import.meta.url).href;
  const repos = new URL("../src/services/repos.ts", import.meta.url).href;
  const child = Bun.spawn([process.execPath, "--eval", `
    import { checkPush, createProtection, matchesBranch } from ${JSON.stringify(module)};
    import { startTestServer } from ${JSON.stringify(helpers)};
    import { createUser } from ${JSON.stringify(users)};
    import { createRepo } from ${JSON.stringify(repos)};
    const pattern = "a*".repeat(16) + "b";
    const results = [
      matchesBranch(pattern, "a".repeat(80)),
      matchesBranch(pattern, "a".repeat(80) + "b"),
      matchesBranch("**a".repeat(16) + "b", "a/".repeat(40)),
    ];
    const srv = await startTestServer({ features: { actions: false, mirrors: false, federation: false } });
    try {
      const user = await createUser(srv.ctx.auth, srv.ctx.db, { username: "reviewer", email: "reviewer@example.test", password: "synthetic-password" });
      const repo = await createRepo(srv.ctx.db, srv.dataDir, { kind: "user", id: user.id, name: user.username }, { name: "fixture" });
      createProtection(srv.ctx.db, repo.id, { pattern, require_pr: true });
      const updates = [{ ref: "refs/heads/" + "a".repeat(80), old: null, new: "1".repeat(40) }];
      results.push((await checkPush(srv.ctx, repo, updates)).length);
      results.push((await srv.fetch("/healthz")).status);
      createProtection(srv.ctx.db, repo.id, { pattern: "a*", require_pr: true });
      results.push((await checkPush(srv.ctx, repo, updates)).length);
      console.log(JSON.stringify(results));
    } finally { await srv.cleanup(); }
  `], { stdout: "pipe", stderr: "pipe", timeout: 2000, killSignal: "SIGKILL" });
  try {
    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(JSON.parse(stdout)).toEqual([false, true, false, 0, 200, 1]);
  } finally {
    child.kill();
    await child.exited;
  }
}, 10_000);
