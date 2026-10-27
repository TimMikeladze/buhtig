import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { openData } from "./db/index.ts";
import { authConfigFromEnv } from "./auth/better-auth.ts";
import { ensureSearch, reindexAll, searchStats } from "./services/search-index.ts";

const USAGE = `buhtig search <command> [--data <dir>]

  reindex    rebuild the search index from the database and default branches
  stats      row counts per index

--data defaults to ./buhtig-data (the serve default).`;

export async function runSearch(argv: string[]): Promise<void> {
  const dataIdx = argv.indexOf("--data");
  const dataDir = dataIdx >= 0 ? (argv[dataIdx + 1] as string) : "./buhtig-data";
  const [cmd] = argv;
  const { db }: { db: Database } = await openData(join(dataDir, "buhtig.db"), authConfigFromEnv());
  try {
    ensureSearch(db);
    if (cmd === "reindex") {
      const { prose, code } = await reindexAll(db, dataDir);
      console.log(`reindexed ${prose} documents and ${code} code files`);
      return;
    }
    if (cmd === "stats") {
      console.log(JSON.stringify(searchStats(db), null, 2));
      return;
    }
    console.log(USAGE);
    process.exitCode = cmd === undefined || cmd === "help" ? 0 : 2;
  } finally {
    db.close();
  }
}
