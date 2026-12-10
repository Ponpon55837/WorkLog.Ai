import { renameSync } from "node:fs";
import { databaseName, holdDatabaseName } from "../../packages/storage/src/database-open.js";

// #659 M-r2 test helper: a restore that dies holding the name, right after it claimed the database file.
const [databasePath, mode] = process.argv.slice(2) as [string, string];
holdDatabaseName(databaseName(databasePath), 0, () => {
  renameSync(databasePath, `${databasePath}.replaced-20261210T000000Z-0badc0de.leaving`);
  process.stdout.write("claimed\n");
  if (mode === "die") process.kill(process.pid, "SIGKILL");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
});
