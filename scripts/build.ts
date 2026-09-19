// `bun run build`: build the UI, embed web/dist, compile dist/bunhub, then put the embedded-assets stub back
// (also when a step fails) so the working tree never keeps the generated module.
export {};

async function run(cmd: string[]): Promise<number> {
  return Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"] }).exited;
}

let code = await run(["bun", "run", "build:web"]);
try {
  if (code === 0) code = await run(["bun", "run", "scripts/embed-web.ts"]);
  if (code === 0) code = await run(["bun", "build", "--compile", "--minify", "src/cli.ts", "--outfile", "dist/bunhub"]);
} finally {
  await run(["bun", "run", "scripts/embed-web.ts", "--stub"]);
}
process.exit(code);
