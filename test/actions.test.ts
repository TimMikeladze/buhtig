import { describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matchesFilters, matchesTrigger } from "../src/actions/events.ts";
import { parseUses } from "../src/actions/actions.ts";
import { parseEnvFile, parseWorkflowCommand, runJob, shellSpec, Masker } from "../src/actions/exec.ts";
import { type Contexts, type Json, evaluateCondition, evaluateExpression } from "../src/actions/expr.ts";
import { expandMatrix, planWorkflow } from "../src/actions/plan.ts";
import { loadWorkflowsFromDir, parseWorkflowFile } from "../src/actions/workflows.ts";
import { makeTempDir } from "./helpers.ts";

const CI = `
name: CI
on:
  push:
    branches: [main, "releases/**"]
    paths-ignore: ["docs/**"]
  pull_request:
    types: [opened, synchronize]
env:
  GREETING: hello
jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [20, 22]
        include:
          - node: 22
            experimental: true
    outputs:
      built: \${{ steps.b.outputs.artifact }}
    steps:
      - id: b
        run: echo "artifact=app.tar" >> "$GITHUB_OUTPUT"
  package:
    needs: [build]
    runs-on: [self-hosted, linux]
    steps:
      - run: echo done
`;

function contexts(extra: Record<string, Json> = {}): Contexts {
  return { github: { event_name: "push", ref: "refs/heads/main" }, vars: {}, secrets: {}, needs: {}, inputs: {}, ...extra };
}

describe("parsing and validation", () => {
  test("a valid workflow parses into events, jobs and steps", async () => {
    const workflow = await parseWorkflowFile(".github/workflows/ci.yml", CI);
    expect(workflow.errors).toEqual([]);
    expect(workflow.name).toBe("CI");
    expect(Object.keys(workflow.template!.events).sort()).toEqual(["pull_request", "push"]);
    expect(workflow.model!.jobs.map((job) => job.id)).toEqual(["build", "package"]);
  });

  test("schema errors carry the line and column", async () => {
    const workflow = await parseWorkflowFile("ci.yml", "on: push\njobs:\n  a:\n    runs-on: x\n    bogus: 1\n    steps: []\n");
    expect(workflow.template).toBeUndefined();
    expect(workflow.errors[0]?.message).toContain("Unexpected value 'bogus'");
    expect(workflow.errors[0]?.line).toBe(5);
  });

  test("a step cannot be both run and uses", async () => {
    const workflow = await parseWorkflowFile("ci.yml", "on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: echo hi\n        uses: actions/checkout@v4\n");
    expect(workflow.errors.map((e) => e.message).join()).toContain("Unexpected value 'uses'");
  });

  test("needs that names a job which does not exist is rejected", async () => {
    const yaml = "on: push\njobs:\n  a:\n    runs-on: x\n    steps: [{run: echo}]\n  b:\n    needs: [nope]\n    runs-on: x\n    steps: [{run: echo}]\n";
    const workflow = await parseWorkflowFile("ci.yml", yaml);
    expect(workflow.model).toBeUndefined();
    expect(workflow.errors.map((e) => e.message).join()).toContain("depends on unknown job 'nope'");
  });

  test("a cycle in needs is rejected", async () => {
    const yaml = "on: push\njobs:\n  a:\n    runs-on: x\n    steps: [{run: echo}]\n  b:\n    needs: [c]\n    runs-on: x\n    steps: [{run: echo}]\n  c:\n    needs: [b]\n    runs-on: x\n    steps: [{run: echo}]\n";
    const workflow = await parseWorkflowFile("ci.yml", yaml);
    expect(workflow.errors.map((e) => e.message).join()).toContain("cycle");
  });

  test("a directory of workflows loads, and a missing one is not an error", async () => {
    const dir = await makeTempDir();
    await mkdir(join(dir, ".github/workflows"), { recursive: true });
    await writeFile(join(dir, ".github/workflows/ci.yml"), CI);
    const loaded = await loadWorkflowsFromDir(dir);
    expect(loaded.map((w) => w.path)).toEqual([".github/workflows/ci.yml"]);
    expect(await loadWorkflowsFromDir(join(dir, "nope"))).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("expressions", () => {
  test("operators, functions and contexts behave as GitHub's do", async () => {
    const ctx = { contexts: contexts() };
    expect(evaluateExpression("github.event_name == 'push'", ctx)).toBe(true);
    expect(evaluateExpression("format('{0}-{1}', 'a', 2)", ctx)).toBe("a-2");
    expect(evaluateExpression("contains(fromJSON('[1,2]'), 2)", ctx)).toBe(true);
    expect(evaluateExpression("startsWith(github.ref, 'refs/heads/')", ctx)).toBe(true);
  });

  test("status functions answer to the current status", async () => {
    const ctx = contexts();
    expect(evaluateCondition("always()", { contexts: ctx, status: "failure" })).toBe(true);
    expect(evaluateCondition("success()", { contexts: ctx, status: "failure" })).toBe(false);
    expect(evaluateCondition("failure()", { contexts: ctx, status: "failure" })).toBe(true);
  });

  test("an unknown context is an error, not an empty value", async () => {
    expect(() => evaluateExpression("nope.thing", { contexts: contexts() })).toThrow();
  });
});

describe("matrix and planning", () => {
  test("include extends a matching leg and appends when nothing matches", () => {
    const legs = expandMatrix({ node: [20, 22], include: [{ node: 22, experimental: true }, { node: 24 }] });
    expect(legs).toEqual([{ node: 20 }, { node: 22, experimental: true }, { node: 24 }]);
  });

  test("exclude removes a leg before include runs", () => {
    const legs = expandMatrix({ os: ["linux", "mac"], node: [20, 22], exclude: [{ os: "mac", node: 20 }] });
    expect(legs).toEqual([
      { os: "linux", node: 20 },
      { os: "linux", node: 22 },
      { os: "mac", node: 22 },
    ]);
  });

  test("planning names matrix legs, flattens labels and orders by needs", async () => {
    const workflow = await parseWorkflowFile("ci.yml", CI);
    const plan = planWorkflow(workflow.model!, contexts());
    expect(plan.errors).toEqual([]);
    expect(plan.jobs.map((job) => job.id)).toEqual(["build (20)", "build (22, true)", "package"]);
    expect(plan.jobs[2]?.labels).toEqual(["self-hosted", "linux"]);
    expect(plan.jobs[2]?.needs).toEqual(["build"]);
  });
});

describe("trigger matching", () => {
  test("filter patterns follow GitHub's dialect", () => {
    expect(matchesFilters("main", ["main"])).toBe(true);
    expect(matchesFilters("releases/1/2", ["releases/*"])).toBe(false);
    expect(matchesFilters("releases/1/2", ["releases/**"])).toBe(true);
    expect(matchesFilters("releases/1-alpha", ["releases/**", "!releases/**-alpha"])).toBe(false);
  });

  test("push filters decide on branch and path", async () => {
    const template = (await parseWorkflowFile("ci.yml", CI)).template!;
    expect(matchesTrigger(template, { name: "push", ref: "refs/heads/main", paths: ["src/a.ts"] })).toBe(true);
    expect(matchesTrigger(template, { name: "push", ref: "refs/heads/other", paths: ["src/a.ts"] })).toBe(false);
    expect(matchesTrigger(template, { name: "push", ref: "refs/heads/main", paths: ["docs/a.md"] })).toBe(false);
    expect(matchesTrigger(template, { name: "push", ref: "refs/heads/releases/1/2", paths: ["src/a.ts"] })).toBe(true);
  });

  test("activity types and unlisted events are filtered out", async () => {
    const template = (await parseWorkflowFile("ci.yml", CI)).template!;
    expect(matchesTrigger(template, { name: "pull_request", ref: "refs/heads/main", action: "opened" })).toBe(true);
    expect(matchesTrigger(template, { name: "pull_request", ref: "refs/heads/main", action: "closed" })).toBe(false);
    expect(matchesTrigger(template, { name: "issues", action: "opened" })).toBe(false);
  });
});

describe("runner protocol pieces", () => {
  test("workflow commands parse, with their escaping undone", () => {
    expect(parseWorkflowCommand("::set-output name=x::hi%0Athere")).toEqual({ name: "set-output", props: { name: "x" }, message: "hi\nthere" });
    expect(parseWorkflowCommand("::add-mask::s3cret")).toEqual({ name: "add-mask", props: {}, message: "s3cret" });
    expect(parseWorkflowCommand("echo hi")).toBeNull();
  });

  test("runtime files parse key=value and heredocs", () => {
    expect(parseEnvFile("a=1\nb<<EOF\nline1\nline2\nEOF\nc=3\n")).toEqual({ a: "1", b: "line1\nline2", c: "3" });
  });

  test("the masker replaces secrets and ignores trivial ones", () => {
    const masker = new Masker();
    masker.add("s3cret");
    masker.add("x");
    expect(masker.mask("token=s3cret x")).toBe("token=*** x");
  });

  test("shells map to a command with the script substituted", () => {
    expect(shellSpec("bash").command).toContain("--norc");
    expect(shellSpec("python").command[0]).toBe("python3");
    expect(shellSpec("my-shell -x {0}").command).toEqual(["my-shell", "-x", "{0}"]);
  });
});

describe("running a job", () => {
  async function run(yaml: string, jobIndex = 0, extra: Record<string, Json> = {}) {
    const workflow = await parseWorkflowFile("ci.yml", yaml);
    expect(workflow.errors).toEqual([]);
    const ctx = contexts(extra);
    const plan = planWorkflow(workflow.model!, ctx);
    const workspace = await makeTempDir("buhtig-job-");
    const lines: string[] = [];
    const result = await runJob(plan.jobs[jobIndex]!, {
      workspace,
      contexts: ctx,
      cacheDir: join(workspace, "cache"),
      onLog: (line) => lines.push(line),
    });
    await rm(workspace, { recursive: true, force: true });
    return { result, lines };
  }

  test("steps run in order, outputs and env carry forward, and secrets are masked", async () => {
    const { result, lines } = await run(
      [
        "on: push",
        "jobs:",
        "  a:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - id: one",
        "        run: |",
        '          echo "value=42" >> "$GITHUB_OUTPUT"',
        '          echo "SEEN=yes" >> "$GITHUB_ENV"',
        "      - run: echo \"got ${{ steps.one.outputs.value }} and $SEEN and ${{ secrets.TOKEN }}\"",
        "",
      ].join("\n"),
      0,
      { secrets: { TOKEN: "hunter2hunter2" } },
    );
    expect(result.conclusion).toBe("success");
    expect(lines.join("\n")).toContain("got 42 and yes and ***");
  });

  test("a failing step fails the job and later steps are skipped", async () => {
    const { result } = await run("on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: exit 3\n      - run: echo unreachable\n");
    expect(result.conclusion).toBe("failure");
    expect(result.steps.map((s) => s.outcome)).toEqual(["failure", "skipped"]);
  });

  test("continue-on-error keeps the job green and always() still runs", async () => {
    const yaml = [
      "on: push",
      "jobs:",
      "  a:",
      "    runs-on: x",
      "    steps:",
      "      - run: exit 1",
      "        continue-on-error: true",
      "      - if: always()",
      "        run: echo after",
      "",
    ].join("\n");
    const { result, lines } = await run(yaml);
    expect(result.conclusion).toBe("success");
    expect(result.steps[0]?.outcome).toBe("failure");
    expect(result.steps[0]?.conclusion).toBe("success");
    expect(lines.join("\n")).toContain("after");
  });

  test("job outputs come from step outputs", async () => {
    const yaml = [
      "on: push",
      "jobs:",
      "  a:",
      "    runs-on: x",
      "    outputs:",
      "      built: ${{ steps.one.outputs.artifact }}",
      "    steps:",
      "      - id: one",
      '        run: echo "artifact=app.tar" >> "$GITHUB_OUTPUT"',
      "",
    ].join("\n");
    const { result } = await run(yaml);
    expect(result.outputs).toEqual({ built: "app.tar" });
  });

  test("a local composite action receives its inputs and returns its outputs", async () => {
    const workspace = await makeTempDir("buhtig-job-");
    await mkdir(join(workspace, "tools/greet"), { recursive: true });
    await writeFile(
      join(workspace, "tools/greet/action.yml"),
      [
        "name: greet",
        "inputs:",
        "  who:",
        "    default: world",
        "outputs:",
        "  message:",
        "    value: ${{ steps.say.outputs.message }}",
        "runs:",
        "  using: composite",
        "  steps:",
        "    - id: say",
        "      shell: bash",
        "      run: |",
        '        echo "message=hi ${{ inputs.who }}" >> "$GITHUB_OUTPUT"',
        "",
      ].join("\n"),
    );
    const yaml = [
      "on: push",
      "jobs:",
      "  a:",
      "    runs-on: x",
      "    steps:",
      "      - id: greet",
      "        uses: ./tools/greet",
      "        with:",
      "          who: buhtig",
      "      - run: echo \"said ${{ steps.greet.outputs.message }}\"",
      "",
    ].join("\n");
    const workflow = await parseWorkflowFile("ci.yml", yaml);
    const ctx = contexts();
    const plan = planWorkflow(workflow.model!, ctx);
    const lines: string[] = [];
    const result = await runJob(plan.jobs[0]!, { workspace, contexts: ctx, cacheDir: join(workspace, "cache"), onLog: (line) => lines.push(line) });
    await rm(workspace, { recursive: true, force: true });
    expect(result.conclusion).toBe("success");
    expect(lines.join("\n")).toContain("said hi buhtig");
  });

  test("a job's defaults.run settings apply to steps that do not set them", async () => {
    const workspace = await makeTempDir("buhtig-job-");
    await mkdir(join(workspace, "sub"), { recursive: true });
    const yaml = [
      "on: push",
      "jobs:",
      "  a:",
      "    runs-on: x",
      "    defaults:",
      "      run:",
      "        working-directory: sub",
      "    steps:",
      "      - run: pwd",
      "",
    ].join("\n");
    const workflow = await parseWorkflowFile("ci.yml", yaml);
    const ctx = contexts();
    const plan = planWorkflow(workflow.model!, ctx);
    const lines: string[] = [];
    const result = await runJob(plan.jobs[0]!, { workspace, contexts: ctx, cacheDir: join(workspace, "cache"), onLog: (line) => lines.push(line) });
    await rm(workspace, { recursive: true, force: true });
    expect(result.conclusion).toBe("success");
    expect(lines.join("\n")).toContain("/sub");
  });
});

describe("parseUses", () => {
  test("a well-formed reference splits into owner, repo, subdir and ref", () => {
    expect(parseUses("actions/checkout@v4")).toEqual({ owner: "actions", repo: "checkout", subdir: "", ref: "v4" });
    expect(parseUses("actions/cache/save@v3.3.2")).toEqual({ owner: "actions", repo: "cache", subdir: "save", ref: "v3.3.2" });
    expect(parseUses("o/r/sub/dir/deep@0123abcd")).toEqual({ owner: "o", repo: "r", subdir: "sub/dir/deep", ref: "0123abcd" });
  });

  test.each([
    "../escape@v1", // local-looking, rejected by the existing rule
    "../../etc/passwd@v1", // traversal before the @
    "ok/../../etc@v1", // traversal in the path
    "ok/repo/..@v1", // dot-dot segment
    "ok/repo/.@v1", // bare dot segment
    "ok/repo/@v1", // empty segment
    "ok/repo/sub\x1b[31m@v1", // control characters
    "docker://alpine@v1", // docker reference, not a repo
    "no-at-sign",
    "@v1",
    "onlyref@",
  ])("%s is rejected", (uses) => {
    expect(parseUses(uses)).toBeNull();
  });

  test.each(["ok/repo@-upload-pack=evil", "ok/repo@refs/..heads", "ok/repo@/abs", "ok/repo@v1;rm -rf /", "ok/repo@v1 x"])("%s is rejected", (uses) => {
    expect(parseUses(uses)).toBeNull();
  });

  test("refs that name real branches and tags pass", () => {
    expect(parseUses("ok/repo@refs/tags/v1.2.3")!.ref).toBe("refs/tags/v1.2.3");
    expect(parseUses("ok/repo@releases/2026-09")!.ref).toBe("releases/2026-09");
  });
});
