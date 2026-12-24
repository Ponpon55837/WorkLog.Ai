import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// #659 M-r2 test helper: one whole restore in a process of its own that stops at one of seven points of the change it
// makes while holding the name, says so on stdout ("reached <point>") and blocks there until the test kills it (SIGKILL,
// so no handler runs and the operating system takes its locks back). The test, not this process, sends the signal: on
// Windows a process that ends itself is reported with an exit code and no signal, one ended by its parent with the signal.
const [source, databasePath, backupDirectory, point] = process.argv.slice(2) as [string, string, string, string];
const halt = (at: string) => {
  process.stdout.write(`reached ${at}\n`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
};
const die = (at: string) => {
  if (at === point) halt(at);
};
const { renameSync, linkSync } = fs;
let sideFiles = 0;
fs.renameSync = ((from: string, to: string) => {
  const claim = from === databasePath;
  const seal = String(from).endsWith(".leaving") && String(from).startsWith(`${databasePath}.replaced-`);
  const side = String(from) === `${databasePath}-wal` || String(from) === `${databasePath}-shm`;
  if (claim) die("1-holding-before-claim");
  if (seal) die("4-collected-before-seal");
  renameSync(from, to);
  if (claim) die("2-claimed");
  if (side && (sideFiles += 1) === 1) die("3-one-side-file-moved");
  if (seal) die("5-sealed");
}) as typeof fs.renameSync;
fs.linkSync = ((from: string, to: string) => {
  if (to === databasePath) die("6-backed-up-before-publish");
  linkSync(from, to);
  if (to === databasePath) die("7-published-before-removal");
}) as typeof fs.linkSync;
syncBuiltinESMExports();

const { databaseName, holdDatabaseName } = await import("../../packages/storage/src/database-open.js");
if (point === "3-one-side-file-moved") {
  // A whole restore's in-use look leaves no WAL behind when nothing else has the database open, so this point is set
  // up by hand: the name held, the database file claimed, the WAL moved, "-shm" still at the name.
  const kept = `${databasePath}.replaced-20261210T000000Z-0badc0de`;
  holdDatabaseName(databaseName(databasePath), 0, () => {
    renameSync(databasePath, `${kept}.leaving`);
    renameSync(`${databasePath}-wal`, `${kept}-wal`);
    halt(point);
  });
}
const { initializeWorkIntelligenceDatabase, restoreDatabase } = await import("../../packages/storage/src/index.js");
const result = restoreDatabase({
  source,
  databasePath,
  upgradeAllowedAt: databaseName(databasePath),
  backup: { directory: backupDirectory },
  initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
