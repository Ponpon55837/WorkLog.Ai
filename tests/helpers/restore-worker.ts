import { initializeWorkIntelligenceDatabase, restoreDatabase } from "../../packages/storage/src/index.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

// One whole restore in a process of its own (tests/helpers/restore-world.ts, `restoreInAnotherProcess`): its answer on
// the last line of stdout, as JSON.
const [source, databasePath, backupDirectory] = process.argv.slice(2) as [string, string, string];

try {
  const result = restoreDatabase({
    source,
    databasePath,
    upgradeAllowedAt: databaseName(databasePath),
    backup: { directory: backupDirectory },
    initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stdout.write(`${JSON.stringify({ code: (error as { code?: unknown }).code ?? String(error) })}\n`);
}
