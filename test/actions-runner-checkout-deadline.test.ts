import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { runRunner } from "../src/runner-cli.ts";
import { makeTempDir } from "./helpers.ts";

test.each(["literal", "matrix"])("the %s job deadline terminates a stalled checkout before execution starts", async (kind) => {
  const dataDir = await makeTempDir();
  let completion: { conclusion: string; error?: string } | undefined;
  const server: Bun.Server<undefined> = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/acquire")) return Response.json({
      job: { id: 1, run_id: 1, name: "Job", job_key: "job", leg_id: "job", matrix: null, labels: ["self-hosted"], attempt: 1 },
      run: { id: 1, number: 1, attempt: 1, event: "push", ref: "refs/heads/main", sha: "a".repeat(40), workflow_path: "ci.yml", workflow_name: "CI", actor: "fixture" },
      repository: { id: 1, full_name: "fixture/repo", owner: "fixture", name: "repo", clone_url: `http://127.0.0.1:${server.port}/fixture/repo.git`, default_branch: "main" },
      workflow_content: "name: CI\non: push\njobs:\n  job:\n    runs-on: self-hosted\n" + (kind === "matrix" ? "    strategy:\n      matrix:\n        limit: [0.001]\n    timeout-minutes: ${{ matrix.limit }}\n" : "    timeout-minutes: 0.001\n") + "    steps:\n      - run: echo unreachable\n",
      contexts: { github: { event: {} }, secrets: {}, vars: {}, needs: {}, inputs: {} }, token: "attempt",
      server_url: `http://127.0.0.1:${server.port}`, api_url: "", results_url: "", cache_url: "", lease_expires_at: new Date(Date.now() + 60000).toISOString(),
    });
    if (path.endsWith("/complete")) { completion = await request.json() as typeof completion; return Response.json({ ok: true }); }
    if (path.includes(".git")) { await Bun.sleep(600); return new Response("stalled git remote", { status: 500 }); }
    return Response.json({ ok: true });
  } });
  const started = performance.now();
  try {
    await runRunner(["--url", `http://127.0.0.1:${server.port}`, "--token", "runner", "--once", "--backend", "host", "--unsafe-host", "--data", dataDir]);
    expect(performance.now() - started).toBeLessThan(400);
    expect(completion).toMatchObject({ conclusion: "failure", error: "Job timeout exceeded" });
  } finally { await server.stop(true); await rm(dataDir, { recursive: true, force: true }); }
});
