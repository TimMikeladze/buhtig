# Retrospective

12 attempts over 11 tasks; tiers #hash((standard . 12)); verdicts #hash((accept . 12)); logged cost $7.10 (the retro itself $0.04).

## Went well
- 10 of 11 tasks were accepted on the first attempt. Every attempt ran on the standard tier, and every check that ran passed.
- Total spend was about $6.9 across all attempts, and no task cost more than $0.87.
- The e2e script (t10) passed all 15 steps against the compiled binary with no product code changes. That confirms the pre-receive hook and the no-source-tree-at-runtime rule hold.
- The README samples in t11 came from a real session against dist/bunhub, as the stack rules require. t11 also filled a spec gap by adding GET /api/v1/users/:name.
- The layout, security and testing rules were followed. Typecheck stayed clean throughout, and there were no leftover temp dirs.

## Went wrong
- The only retry was t4 attempt 2 (about $0.21). It was a merge conflict in src/server.ts. t4 (git HTTP) and t6 (issues) both edited that file to mount their routers and import their modules. The retry did nothing except merge imports.
- Three worker summaries (t4 attempt 2, t7, t9) had to explain that the 'boom' stack trace in test output comes from a deliberate test in test/issues.test.ts. The noisy output looks like a failure, so it costs attention and tokens each time.
- t11 had to add GET /api/v1/users/:name because the spec listed it but t2 (users) did not deliver it. The planner's task split missed one spec endpoint, and it was only caught at the docs stage.
- Several workers (t3, t6, t7, t9) reported that they did not run `bun run build` or e2e. This caused no failure in this run, so it is only a note.

## Proposed changes (not applied)
- **Add a rule that tasks which can run in parallel must not edit the same shared file. Either have the scaffold task (t1) create src/server.ts with a single route-registration point (for example src/api/index.ts, or one import and mount line per area kept in separate lines), or have the planner put tasks that must edit src/server.ts in the same dependency chain. Also have the planner list each task's shared files in the task description, so the orchestrator can serialize on overlaps.** (Planner guidance (task splitting and dependency rules), plus the t1 scaffold task description): The only retry in the run (t4 attempt 2, $0.21) was a merge conflict in src/server.ts between t4 and t6, both adding a router mount and import. Avoiding it costs nothing and removes the retry.
- **Add a testing rule: tests that deliberately trigger errors (for example a throwing event handler) must stub or silence console.error and restore it afterwards, so a passing `bun test` prints no stack traces.** (Stack rules, Tests section): Three separate workers (t4 attempt 2, t7, t9) noted that the 'boom' stack trace in test/issues.test.ts is deliberate. Clean output removes that ambiguity for workers and for whoever reads the logs.
- **Ask the planner to check each spec endpoint or feature against the tasks' scope. Every route in docs/spec.md should be named in exactly one task's acceptance list, including small ones such as public profile lookups.** (Planner guidance (coverage check after the split)): t11 found GET /users/:name in the spec but missing from the built app, which means t2's scope did not cover it. The gap was found late and fixed inside a docs task.
