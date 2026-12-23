// Shows, on synthetic data, that a restore puts a new-format database where the App refuses to update one directly.
// Usage: pnpm build && node docs/experiments/restore-location/reproduce.mjs
import assert from "node:assert/strict";
import console from "node:console";
import { linkSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  LATEST,
  databaseName,
  desktopCore,
  difference,
  macStorage,
  nativeStorage,
  oldDatabase,
  restoreInApp,
  runCli,
  snapshot,
  versionOf,
  world,
} from "./world.mjs";

const { storagePolicy, allowMigrationFor } = desktopCore;

async function show(title, prepare, restore) {
  const at = world();
  const { databasePath, storage } = prepare(at);
  const source = oldDatabase(join(at.backups, "old-backup.sqlite"));
  const { risk, evidence } = await storage.classify(databaseName(databasePath));
  const before = snapshot(at.root);
  const versionBefore = versionOf(databasePath);
  const outcome = await restore({ at, databasePath, source, storage });
  const after = snapshot(at.root);
  console.log(`\n## ${title}`);
  console.log(`location: ${risk} (${evidence.join(", ")}); migrationBlocked=${storagePolicy(risk).migrationBlocked}`);
  console.log(`direct update of an old database here: ${allowMigrationFor(true, risk) ? "allowed" : "refused"}`);
  console.log(`restore: ${outcome}`);
  console.log(`version at the destination: ${versionBefore} -> ${versionOf(databasePath)} (this program: ${LATEST})`);
  console.log(`before:\n${before.map((line) => `  ${line}`).join("\n")}`);
  console.log(
    `changed:\n${
      difference(before, after)
        .map((line) => `  ${line}`)
        .join("\n") || "  (nothing)"
    }`,
  );
  assert.equal(storagePolicy(risk).migrationBlocked, true, "the location must be one the product blocks");
  return versionOf(databasePath) === LATEST;
}

const inApp = async ({ at, ...request }) => {
  const { ok, reason, events } = await restoreInApp({ world: at, ...request });
  return `${ok ? "succeeded" : `refused (${reason})`}; steps: ${events.join(", ")}`;
};
const inCli = async ({ at, databasePath, source }) => {
  const { code, output } = await runCli(at, databasePath, ["restore", source]);
  return `exit ${code}; ${output.trim().split("\n").at(-2) ?? ""}`;
};
const hardLinked = (at) => {
  const databasePath = oldDatabase(join(at.local, "work-intelligence.sqlite"));
  linkSync(databasePath, join(at.local, "second-name.sqlite"));
  return { databasePath, storage: nativeStorage() };
};

const results = [
  await show(
    "App, cloud folder (the product's macOS rule)",
    (at) => ({
      databasePath: oldDatabase(join(at.cloud, "work-intelligence.sqlite")),
      storage: macStorage(at.home),
    }),
    inApp,
  ),
  await show("App, hard-linked file (this machine's own verdict)", hardLinked, inApp),
  await show("CLI, hard-linked file (this machine's own verdict)", hardLinked, inCli),
];
console.log(
  `\nreplaced by the new format at a blocked location: ${results.filter(Boolean).length} of ${results.length}`,
);
console.log(`node ${process.version}, sqlite ${process.versions.sqlite}, ${process.platform}-${process.arch}`);
