import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runJob } from "../src/actions/exec.ts";
import type { Contexts } from "../src/actions/expr.ts";
import { planWorkflow } from "../src/actions/plan.ts";
import { parseWorkflowFile } from "../src/actions/workflows.ts";

const contexts: Contexts = { github: {}, vars: {}, secrets: {}, needs: {}, inputs: {} };

async function run(steps: string, prepare?: (workspace: string) => Promise<void>) {
  const workspace = await mkdtemp(join(tmpdir(), "buhtig-stdout-commands-"));
  const lines: string[] = [];
  const initialPath = `${join(workspace, "trusted-bin")}:/usr/bin:/bin`;
  try {
    await prepare?.(workspace);
    const workflow = await parseWorkflowFile("ci.yml", `on: push\njobs:\n  job:\n    runs-on: linux\n    steps:\n${steps}`);
    expect(workflow.errors).toEqual([]);
    const result = await runJob(planWorkflow(workflow.model!, contexts).jobs[0]!, {
      workspace,
      cacheDir: join(workspace, "cache"),
      contexts,
      env: { PATH: initialPath, STDOUT_CONTROLLED: "original" },
      onLog: line => lines.push(line),
    });
    return { result, lines };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

async function tool(workspace: string, directory: string, value: string) {
  const bin = join(workspace, directory);
  await mkdir(bin);
  await writeFile(join(bin, "stdout-tool"), `#!/bin/sh\nprintf '%s\\n' '${value}'\n`, { mode: 0o755 });
  return bin;
}

test("logged set-env fails before a later step can use repository-controlled environment", async () => {
  const { result, lines } = await run(
    `      - shell: sh
        run: cat repository-log.txt
      - id: later
        if: always()
        shell: sh
        run: printf 'value=%s\\n' "$STDOUT_CONTROLLED" >> "$GITHUB_OUTPUT"
`,
    workspace => writeFile(join(workspace, "repository-log.txt"), "::set-env name=STDOUT_CONTROLLED::injected\n"),
  );
  expect(result.conclusion).toBe("failure");
  expect(result.steps.map(step => step.outcome)).toEqual(["failure"]);
  expect(lines.join("\n")).toMatch(/set-env.*disabled.*GITHUB_ENV/);
});

test("logged add-path fails before a later step can use repository-controlled PATH", async () => {
  const { result, lines } = await run(
    `      - shell: sh
        run: cat repository-log.txt
      - id: later
        if: always()
        shell: sh
        run: |
          printf 'tool=%s\\n' "$(stdout-tool)" >> "$GITHUB_OUTPUT"
          printf 'path=%s\\n' "$PATH" >> "$GITHUB_OUTPUT"
`,
    async workspace => {
      await tool(workspace, "trusted-bin", "trusted");
      const untrustedBin = await tool(workspace, "repository-bin", "repository-controlled");
      await writeFile(join(workspace, "repository-log.txt"), `::add-path::${untrustedBin}\n`);
    },
  );
  expect(result.conclusion).toBe("failure");
  expect(result.steps.map(step => step.outcome)).toEqual(["failure"]);
  expect(lines.join("\n")).toMatch(/add-path.*disabled.*GITHUB_PATH/);
});

test("environment files still set later step environment and PATH", async () => {
  const { result } = await run(
    `      - shell: sh
        run: |
          printf 'STDOUT_CONTROLLED=from-file\\n' >> "$GITHUB_ENV"
          printf '%s\\n' "$GITHUB_WORKSPACE/file-bin" >> "$GITHUB_PATH"
      - id: later
        shell: sh
        run: |
          printf 'value=%s\\n' "$STDOUT_CONTROLLED" >> "$GITHUB_OUTPUT"
          printf 'tool=%s\\n' "$(stdout-tool)" >> "$GITHUB_OUTPUT"
`,
    async workspace => { await tool(workspace, "file-bin", "from-path-file"); },
  );
  expect(result.conclusion).toBe("success");
  expect(result.steps[1]!.outputs).toEqual({ value: "from-file", tool: "from-path-file" });
});

test("stdout masks and outputs still work with file outputs", async () => {
  const { result, lines } = await run(`      - id: first
        shell: sh
        run: |
          printf '%s\\n' '::add-mask::synthetic-dynamic-value'
          printf '%s\\n' '::set-output name=legacy::workflow-output'
          printf 'modern=file-output\\n' >> "$GITHUB_OUTPUT"
      - shell: sh
        run: |
          echo "synthetic-dynamic-value"
          echo "\${{ steps.first.outputs.legacy }}/\${{ steps.first.outputs.modern }}"
`);
  expect(lines).toEqual(["***", "workflow-output/file-output"]);
  expect(result.conclusion).toBe("success");
  expect(result.steps[0]!.outputs).toEqual({ legacy: "workflow-output", modern: "file-output" });
});
