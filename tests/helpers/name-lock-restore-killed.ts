import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// #659 M-r2 test helper: one whole restore in a process of its own that is killed (SIGKILL, so no handler runs and the
// operating system takes its locks back) at one of seven points of the change it makes while holding the name.
const [source, databasePath, backupDirectory, point] = process.argv.slice(2) as [string, string, string, string];
const die = (at: string) => {
  if (at !== point) return;
  process.stdout.write(`killed at ${at}\n`);
  process.kill(process.pid, "SIGKILL");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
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

if (point === "3-one-side-file-moved") {
  // A whole restore's in-use look leaves no WAL behind when nothing else has the database open, so this point is set
  // up by hand: the name held, the database file claimed, the WAL moved, "-shm" still at the name.
  const { holdDatabaseName } = await import("../../packages/storage/src/database-open.js");
  const kept = `${databasePath}.replaced-20261210T000000Z-0badc0de`;
  holdDatabaseName(databasePath, 0, () => {
    renameSync(databasePath, `${kept}.leaving`);
    renameSync(`${databasePath}-wal`, `${kept}-wal`);
    process.stdout.write("killed at 3-one-side-file-moved\n");
    process.kill(process.pid, "SIGKILL");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
  });
}
const { initializeWorkIntelligenceDatabase, restoreDatabase } = await import("../../packages/storage/src/index.js");
const result = restoreDatabase({
  source,
  databasePath,
  backupDirectory,
  initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
