import { expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { evaluateConditionAsync, evaluateExpression, evaluateExpressionAsync } from "../src/actions/expr.ts";
import { HASH_FILES_LIMITS, HashFilesContext, type HashFilesLimits } from "../src/actions/hash-files.ts";
import { runJob } from "../src/actions/exec.ts";
import { planWorkflow } from "../src/actions/plan.ts";
import { parseWorkflowFile } from "../src/actions/workflows.ts";
import { makeTempDir } from "./helpers.ts";

test("synchronous expressions do not perform workspace IO", async () => {
  const workspace = await makeTempDir("buhtig-hash-sync-");
  try {
    await writeFile(join(workspace, "input.txt"), "synthetic input");
    expect(() => evaluateExpression("hashFiles('input.txt')", { contexts: {}, workspace })).toThrow(/asynchronous/i);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

async function fixture(run: (workspace: string) => Promise<void>): Promise<void> {
  const workspace = await makeTempDir("buhtig-hash-");
  try { await run(workspace); }
  finally { await rm(workspace, { recursive: true, force: true }); }
}

async function withHasher(workspace: string, limits: Partial<HashFilesLimits>, run: (hasher: HashFilesContext) => Promise<void>): Promise<void> {
  const hasher = new HashFilesContext(workspace, { ...HASH_FILES_LIMITS, ...limits });
  try { await run(hasher); }
  finally { hasher.close(); }
}

test("runtime hashing sorts and deduplicates matching binary files", async () => {
  await fixture(async workspace => {
    await writeFile(join(workspace, "z.bin"), "second");
    await writeFile(join(workspace, "a.bin"), Buffer.from([0, 255, 10]));
    expect(await evaluateExpressionAsync("hashFiles('z.bin', '*.bin', './a.bin')", { contexts: {}, workspace }))
      .toBe("d1cbd115db536cde1d64209a3d6c595a2e11ea84c8da39f6a545d6de25e39067");
    expect(await evaluateExpressionAsync("hashFiles('missing')", { contexts: {}, workspace })).toBe("");
  });
});

test("runtime expressions retain short circuiting and resolve hashes used as indexes", async () => {
  await fixture(async workspace => {
    const opts = { contexts: {}, workspace };
    expect(await evaluateConditionAsync("false && hashFiles('../unused')", opts)).toBe(false);
    expect(await evaluateConditionAsync("true || hashFiles('../unused')", opts)).toBe(true);
    expect(await evaluateConditionAsync("fromJSON('{}')[hashFiles('missing')] == null", opts)).toBe(true);
  });
});

test.each(["../input", "nested/../input", "/input", "C:/input", "nested\\input", "input\0"])("hash patterns reject unsafe path %j", async pattern => {
  await fixture(async workspace => {
    await withHasher(workspace, {}, async hasher => {
      await expect(hasher.hash([pattern])).rejects.toThrow(/pattern|workspace/i);
    });
  });
});

test("hash patterns have per-pattern and aggregate bounds", async () => {
  await fixture(async workspace => {
    for (const patterns of [["x".repeat(4097)], Array(5).fill("x".repeat(4096)), Array(256).fill("x")]) {
      await withHasher(workspace, {}, async hasher => {
        await expect(hasher.hash(patterns)).rejects.toThrow(/pattern|limit/i);
      });
    }
  });
});

test("hashing rejects selected links and never traverses linked directories", async () => {
  await fixture(async workspace => {
    await mkdir(join(workspace, "nested"));
    await writeFile(join(workspace, "nested/input"), "synthetic input");
    await symlink("nested/input", join(workspace, "linked-file"));
    await symlink("nested", join(workspace, "linked-directory"));
    await expect(evaluateExpressionAsync("hashFiles('linked-file')", { contexts: {}, workspace })).rejects.toThrow(/regular|symlink|link/i);
    await expect(evaluateExpressionAsync("hashFiles('linked-directory')", { contexts: {}, workspace })).rejects.toThrow(/regular|symlink|link/i);
    expect(await evaluateExpressionAsync("hashFiles('linked-directory/*')", { contexts: {}, workspace })).toBe("");
  });
});

test("hashing rejects a selected nonregular file without opening a blocking stream", async () => {
  await fixture(async workspace => {
    const result = Bun.spawnSync(["mkfifo", join(workspace, "synthetic-pipe")]);
    expect(result.exitCode).toBe(0);
    await expect(evaluateExpressionAsync("hashFiles('synthetic-pipe')", { contexts: {}, workspace })).rejects.toThrow(/regular/i);
  });
});

test("hashing bounds file bytes and shares total input across calls", async () => {
  await fixture(async workspace => {
    await writeFile(join(workspace, "input"), "abcd");
    await withHasher(workspace, { fileBytes: 3 }, async hasher => {
      await expect(hasher.hash(["input"])).rejects.toThrow(/byte limit/i);
    });
    await withHasher(workspace, { totalBytes: 6 }, async hasher => {
      expect(await hasher.hash(["input"])).not.toBe("");
      await expect(hasher.hash(["input"])).rejects.toThrow(/byte limit/i);
    });
  });
});

test("hashing shares directory-entry and file-read budgets across calls", async () => {
  await fixture(async workspace => {
    await writeFile(join(workspace, "input"), "synthetic");
    await writeFile(join(workspace, "other"), "synthetic");
    await withHasher(workspace, { entries: 3 }, async hasher => {
      expect(await hasher.hash(["input"])).not.toBe("");
      await expect(hasher.hash(["input"])).rejects.toThrow(/entry limit/i);
    });
    await withHasher(workspace, { reads: 1 }, async hasher => {
      expect(await hasher.hash(["input"])).not.toBe("");
      await expect(hasher.hash(["input"])).rejects.toThrow(/read limit/i);
    });
  });
});

test("hashing bounds directory depth even when no files match", async () => {
  await fixture(async workspace => {
    await mkdir(join(workspace, "one/two"), { recursive: true });
    await withHasher(workspace, { depth: 1 }, async hasher => {
      await expect(hasher.hash(["missing"])).rejects.toThrow(/depth limit/i);
    });
  });
});

test("one condition cannot exceed its hash-call budget through repeated arguments", async () => {
  await fixture(async workspace => {
    const expression = Array(65).fill("hashFiles('missing') == ''").join(" && ");
    expect(await evaluateConditionAsync(Array(64).fill("hashFiles('missing') == ''").join(" && "), { contexts: {}, workspace })).toBe(true);
    await expect(evaluateConditionAsync(expression, { contexts: {}, workspace })).rejects.toThrow(/call limit/i);
  });
});

test("an expired hash deadline rejects before reading files", async () => {
  await fixture(async workspace => {
    await withHasher(workspace, { timeoutMs: 0 }, async hasher => {
      await expect(hasher.hash(["missing"])).rejects.toThrow(/deadline|timeout/i);
    });
  });
});

test("runtime hashing yields to cancellation during enumeration", async () => {
  await fixture(async workspace => {
    await Promise.all(Array.from({ length: 100 }, (_, i) => writeFile(join(workspace, `file-${i}`), "synthetic")));
    const controller = new AbortController();
    const pending = evaluateExpressionAsync("hashFiles('*')", { contexts: {}, workspace, signal: controller.signal });
    const timer = setTimeout(() => controller.abort(new Error("synthetic cancellation")), 0);
    try { await expect(pending).rejects.toThrow(/synthetic cancellation/i); }
    finally { clearTimeout(timer); }
    await expect(evaluateExpressionAsync("hashFiles('*')", { contexts: {}, workspace, signal: controller.signal })).rejects.toThrow(/synthetic cancellation/i);
  });
});

test("job step conditions await bounded hashing", async () => {
  await fixture(async workspace => {
    await writeFile(join(workspace, "input"), "synthetic");
    const contexts = { github: {}, secrets: {}, vars: {}, inputs: {}, needs: {} };
    const workflow = await parseWorkflowFile("ci.yml", "on: push\njobs:\n  run:\n    runs-on: linux\n    steps:\n      - if: hashFiles('input') != ''\n        run: echo passed > marker\n      - if: hashFiles('missing') != ''\n        run: exit 1\n");
    expect(workflow.errors).toEqual([]);
    const result = await runJob(planWorkflow(workflow.model!, contexts).jobs[0]!, { workspace, cacheDir: join(workspace, "cache"), contexts });
    expect(result.conclusion).toBe("success");
    expect(result.steps.map(step => step.outcome)).toEqual(["success", "skipped"]);
    expect(await Bun.file(join(workspace, "marker")).text()).toBe("passed\n");
  });
});
