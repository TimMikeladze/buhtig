// `bun run demo`: runs `./dist/buhtig demo` on $PORT (else 7070 or the next free port), building first only when
// dist/buhtig doesn't exist. A stale binary is reused: run `bun run build` after changing the code.
import { existsSync } from "node:fs";

const binary = "./dist/buhtig";

if (!existsSync(binary)) {
  console.log("dist/buhtig is missing, building it first");
  const code = await Bun.spawn(["bun", "run", "build"], { stdio: ["inherit", "inherit", "inherit"] }).exited;
  if (code !== 0) process.exit(code);
}

const proc = Bun.spawn([binary, "demo"], { stdio: ["inherit", "inherit", "inherit"] });
// The child removes its temp data dir on these signals, so hand them on instead of dying first.
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => proc.kill(sig));
process.exit(await proc.exited);
