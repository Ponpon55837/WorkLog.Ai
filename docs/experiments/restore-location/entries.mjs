// Which entries bring an old database to the new format at a location the App blocks, measured on a hard-linked file
// (this machine's own verdict), and two properties of the location verdict a fix has to know about.
// Usage: pnpm build && node docs/experiments/restore-location/entries.mjs
import console from "node:console";
import { linkSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import {
  LATEST,
  OLD,
  currentDatabase,
  databaseName,
  desktopCore,
  macStorage,
  nativeStorage,
  oldDatabase,
  processEnvironment,
  productFile,
  runCli,
  runNode,
  versionOf,
  world,
} from "./world.mjs";

const NAME = "work-intelligence.sqlite";

function hardLinked(at) {
  const databasePath = oldDatabase(join(at.local, NAME));
  linkSync(databasePath, join(at.local, "second-name.sqlite"));
  return databasePath;
}

const freePort = () =>
  new Promise((done, failed) => {
    const server = createServer().on("error", failed);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

const cli = (...args) => ({ name: `CLI ${args.join(" ")}`, run: (at, path) => runCli(at, path, args) });

const ENTRIES = [
  cli("maintain"),
  cli("repair-instants"),
  cli("redact", "--dry-run"),
  cli("redact", "--apply"),
  cli("backup"),
  cli("backups"),
  cli("export", "--all"),
  {
    name: "CLI track <folder> --yes",
    run: (at, path) => runCli(at, path, ["track", at.root, "--name", "Apiary", "--yes"]),
  },
  cli("usage", "--all"),
  {
    name: "CLI import --dry-run",
    run: async (at, path) => {
      const other = currentDatabase(join(at.root, "other.sqlite"));
      const file = join(at.root, "export.json");
      const made = await runCli(at, other, ["export", "--all", "--out", file]);
      if (made.code !== 0) return made;
      return runCli(at, path, ["import", file, "--dry-run"]);
    },
  },
  {
    name: "CLI restore <old backup>",
    run: (at, path) => runCli(at, path, ["restore", oldDatabase(join(at.backups, "old-backup.sqlite"))]),
  },
  {
    name: "API server start",
    run: async (at, path) => {
      const port = String(await freePort());
      // Ended by the version on disk, which is what is measured, not by a line of its output.
      return runNode([productFile("apps/server/dist/index.js")], {
        env: { ...processEnvironment(at, path), WORK_INTELLIGENCE_PORT: port },
        input: null,
        timeoutMs: 15_000,
        until: () => versionOf(path) === LATEST,
      });
    },
  },
  {
    name: "MCP start",
    run: (at, path) =>
      runNode([productFile("apps/mcp/dist/index.js")], { env: processEnvironment(at, path), timeoutMs: 15_000 }),
  },
];

const rows = await Promise.all(
  ENTRIES.map(async ({ name, run }) => {
    const at = world();
    const databasePath = hardLinked(at);
    const { risk } = await nativeStorage().classify(databasePath);
    const { code, output } = await run(at, databasePath);
    return { name, risk, code, version: versionOf(databasePath), last: output.trim().split("\n").at(-1) ?? "" };
  }),
);
console.log(`Every database starts at version ${OLD}; this program's is ${LATEST}.`);
for (const { name, risk, code, version, last } of rows) {
  const verdict = version === LATEST ? "UPGRADED" : version === OLD ? "unchanged" : "?";
  console.log(`${verdict.padEnd(9)} ${String(version).padEnd(3)} ${risk} exit=${code} ${name}`);
  if (process.argv.includes("--verbose")) console.log(`          ${last}`);
}

console.log("\nThe verdict of a symbolic link whose target is not there:");
{
  const at = world();
  const link = join(at.local, NAME);
  symlinkSync(join(at.cloud, NAME), link);
  const verdict = async (path) => (await macStorage(at.home).classify(path)).risk;
  console.log(`  classify(link) = ${await verdict(link)}`);
  console.log(`  classify(databaseName(link)) = ${await verdict(databaseName(link))}  <- where the restore writes`);
}

console.log("\nWhether a classifier keeps its verdict (before the fix it did, for the life of the process):");
{
  const at = world();
  const databasePath = oldDatabase(join(at.local, NAME));
  const same = desktopCore.createStorageRiskClassifier();
  const first = (await same(databasePath)).risk;
  linkSync(databasePath, join(at.local, "second-name.sqlite"));
  const second = (await same(databasePath)).risk;
  const fresh = (await desktopCore.createStorageRiskClassifier()(databasePath)).risk;
  console.log(`  before the hard link: ${first}; after it, same classifier: ${second}; a new classifier: ${fresh}`);
}
console.log(`\nnode ${process.version}, sqlite ${process.versions.sqlite}, ${process.platform}-${process.arch}`);
