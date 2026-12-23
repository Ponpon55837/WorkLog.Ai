// The acceptance cases of the restore location rule, against the built product. Each case is independent and runs the
// real controller, supervisor, child process and CLI (see world.mjs for what is stood in for).
//
// Usage: pnpm build && node docs/experiments/restore-location/acceptance.mjs [--baseline] [--only=<id>,<id>]
//   (none)       exit 0 only when every case passes: the acceptance of a fix.
//   --baseline   exit 0 only when exactly the cases marked `now: "red"` fail: the record of the product before the fix.
// WI_PRODUCT_ROOT=<checkout> judges another built checkout.
import console from "node:console";
import { existsSync, linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import {
  LATEST,
  copyDatabaseConsistently,
  currentDatabase,
  databaseName,
  desktopCore,
  difference,
  fixedStorage,
  macStorage,
  nativeStorage,
  newerDatabase,
  oldDatabase,
  projectNames,
  restoreInApp,
  runCli,
  snapshot,
  storage,
  versionOf,
  world,
} from "./world.mjs";

const { allowMigrationFor, restoreMessages, runFailureText, shellMessages } = desktopCore;
/** The reason the App already gives when a switch to a database is held back by its storage. */
const LOCATION_REASON = "migration-blocked-by-storage";
const NAME = "work-intelligence.sqlite";
const RISKS = ["none", "unknown", "network", "removable", "cloud-sync", "hard-link"];
const PARALLEL = 4;

const oldBackup = (at) => oldDatabase(join(at.backups, "old-backup.sqlite"));
const currentBackup = (at) => currentDatabase(join(at.backups, "current-backup.sqlite"));

/** Two names for one file: the one blocked location this machine's own classifier finds without any stand-in. */
function hardLinked(at, make = oldDatabase) {
  const databasePath = make(join(at.local, NAME));
  linkSync(databasePath, join(at.local, "second-name.sqlite"));
  return databasePath;
}

/** One App restore; `wrong` lists what differs from the outcome asked for. */
async function app(at, request, expected) {
  const target = databaseName(request.databasePath);
  const existed = existsSync(target);
  const before = snapshot(at.root);
  const outcome = await restoreInApp({ world: at, ...request });
  const changed = difference(before, snapshot(at.root));
  const said = outcome.ok ? "the restore succeeded" : `refused with ${outcome.reason}`;
  if (expected === "restored") {
    const names = outcome.ok ? projectNames(target).join() : "";
    return [
      !outcome.ok && said,
      versionOf(target) !== LATEST && `the destination holds version ${versionOf(target)}`,
      outcome.ok && names !== projectNames(request.source).join() && `the destination holds ${names}`,
      outcome.ok && existed && !outcome.result.safetyBackup && "no safety backup was reported",
      changed.some((line) => /\.wi-/.test(line)) && "a staging folder was left",
    ].filter(Boolean);
  }
  return [
    outcome.reason !== expected && `expected a refusal with ${expected}: ${said}`,
    changed.length > 0 && `files changed: ${changed.map((line) => line.split(" ").slice(0, 2).join(" ")).join("; ")}`,
    outcome.events.includes("stop") &&
      outcome.events.at(-1) !== "start" &&
      !outcome.ok &&
      "the backend was not brought back",
  ].filter(Boolean);
}

async function cli(at, databasePath, source, expected) {
  const before = snapshot(at.root);
  const { code, output } = await runCli(at, databasePath, ["restore", source]);
  const changed = difference(before, snapshot(at.root));
  if (expected === "restored") {
    return [code !== 0 && `exit ${code}: ${output}`, versionOf(databasePath) !== LATEST && "not restored"].filter(
      Boolean,
    );
  }
  return [
    code === 0 && "the command succeeded",
    changed.length > 0 && `files changed: ${changed.length} lines`,
    !/本機/.test(output) && "the message does not name the way out (a local folder)",
  ].filter(Boolean);
}

/** `rule`: which of the four accepted conditions the case checks. `now`: the result on the product before the fix. */
const CASES = [
  {
    id: "old-hard-link",
    title: "old backup over a hard-linked database (native verdict)",
    rule: "1,3",
    now: "red",
    run: (at) =>
      app(at, { databasePath: hardLinked(at), source: oldBackup(at), storage: nativeStorage() }, LOCATION_REASON),
  },
  {
    id: "old-cloud",
    title: "old backup over a database in a cloud folder",
    rule: "1,3",
    now: "red",
    run: (at) => {
      const databasePath = oldDatabase(join(at.cloud, NAME));
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "old-over-current",
    title: "old backup over a cloud database that is already current (the task's formula would allow it)",
    rule: "1,3",
    now: "red",
    run: (at) => {
      const databasePath = currentDatabase(join(at.cloud, NAME), "Live");
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "file-missing",
    title: "old backup to a cloud folder that has no database file",
    rule: "1,3",
    now: "red",
    run: (at) => {
      const databasePath = join(at.cloud, NAME);
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "folder-missing-cloud",
    title: "old backup to a folder that does not exist, inside a cloud folder",
    rule: "1,3",
    now: "red",
    run: (at) => {
      const databasePath = join(at.cloud, "missing", NAME);
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "folder-missing-local",
    title: "old backup to a local folder that does not exist: fails as today, and creates nothing",
    rule: "2,3",
    now: "green",
    run: (at) => {
      const databasePath = join(at.local, "missing", NAME);
      return app(at, { databasePath, source: oldBackup(at), storage: nativeStorage() }, "failed");
    },
  },
  {
    id: "link-to-cloud",
    title: "a local symbolic link to a database in a cloud folder",
    rule: "1,3",
    now: "red",
    run: (at) => {
      const databasePath = join(at.local, NAME);
      symlinkSync(oldDatabase(join(at.cloud, NAME)), databasePath);
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "dangling-link-to-cloud",
    title: "a local symbolic link to a cloud file that is not there: the restore writes at the link's target",
    rule: "1,3",
    now: "red",
    run: (at) => {
      const databasePath = join(at.local, NAME);
      symlinkSync(join(at.cloud, NAME), databasePath);
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "link-to-local",
    title: "a symbolic link in a cloud folder to a local database: the file is local, so it is restored",
    rule: "1",
    now: "green",
    run: (at) => {
      const databasePath = join(at.cloud, NAME);
      symlinkSync(oldDatabase(join(at.local, NAME)), databasePath);
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, "restored");
    },
  },
  {
    id: "newer-backup",
    title: "a backup from a later program, at a blocked location: the version is the reason, not the location",
    rule: "3",
    now: "green",
    run: (at) => {
      const source = newerDatabase(join(at.backups, "newer-backup.sqlite"));
      return app(at, { databasePath: hardLinked(at), source, storage: nativeStorage() }, "newer-schema");
    },
  },
  {
    id: "current-backup-hard-link",
    title: "a current backup over a hard-linked current database",
    rule: "2",
    now: "green",
    run: (at) => {
      const databasePath = hardLinked(at, (path) => currentDatabase(path, "Live"));
      return app(at, { databasePath, source: currentBackup(at), storage: nativeStorage() }, "restored");
    },
  },
  {
    id: "current-backup-over-old",
    title: "a current backup over an old cloud database (the task's formula would forbid it)",
    rule: "2",
    now: "green",
    run: (at) => {
      const databasePath = oldDatabase(join(at.cloud, NAME));
      return app(at, { databasePath, source: currentBackup(at), storage: macStorage(at.home) }, "restored");
    },
  },
  {
    id: "current-backup-root-spelling",
    title: "a current backup with a project folder stored as `<folder>/`: opening tidies it, which is not an upgrade",
    rule: "2,4",
    now: "green",
    run: (at) => {
      const source = currentBackup(at);
      const db = new DatabaseSync(source);
      try {
        db.exec("UPDATE projects SET root_path = root_path || '/'");
      } finally {
        db.close();
      }
      const databasePath = currentDatabase(join(at.cloud, NAME), "Live");
      return app(at, { databasePath, source, storage: macStorage(at.home) }, "restored");
    },
  },
  {
    id: "old-local",
    title: "old backup over an ordinary local database (native verdict)",
    rule: "1",
    now: "green",
    run: (at) => {
      const databasePath = oldDatabase(join(at.local, NAME));
      return app(at, { databasePath, source: oldBackup(at), storage: nativeStorage() }, "restored");
    },
  },
  {
    id: "leftovers-kept",
    title: "a refusal leaves a dead restore's staging folder and side names as they are",
    rule: "3",
    now: "red",
    run: (at) => {
      const databasePath = oldDatabase(join(at.cloud, NAME));
      const staging = join(at.cloud, ".wi-999999999-00000000-0000-4000-8000-000000000000.tmp");
      mkdirSync(staging);
      writeFileSync(join(staging, NAME), "synthetic leftover");
      return app(at, { databasePath, source: oldBackup(at), storage: macStorage(at.home) }, LOCATION_REASON);
    },
  },
  {
    id: "moved-while-confirming",
    title: "refused midway: the location becomes blocked while the confirmation is open",
    rule: "1,3",
    now: "red",
    run: async (at) => {
      const databasePath = join(at.local, NAME);
      const inCloud = oldDatabase(join(at.cloud, NAME));
      symlinkSync(oldDatabase(join(at.local, "real.sqlite")), databasePath);
      // The user's own change of the link is no part of what the restore did: it is made in the first snapshot too.
      const repoint = (to) => {
        rmSync(databasePath);
        symlinkSync(to, databasePath);
      };
      repoint(inCloud);
      const expectedTree = snapshot(at.root);
      repoint(join(at.local, "real.sqlite"));
      const outcome = await restoreInApp({
        world: at,
        databasePath,
        source: oldBackup(at),
        storage: macStorage(at.home),
        whileConfirming: () => repoint(inCloud),
      });
      const changed = difference(expectedTree, snapshot(at.root)).filter((line) => !line.includes("old-backup.sqlite"));
      return [
        outcome.reason !== LOCATION_REASON &&
          `expected ${LOCATION_REASON}: ${outcome.ok ? "succeeded" : outcome.reason}`,
        changed.length > 0 && `files changed: ${changed.length} lines`,
        outcome.events.includes("stop") &&
          !outcome.ok &&
          outcome.events.at(-1) !== "start" &&
          "backend not brought back",
      ].filter(Boolean);
    },
  },
  {
    id: "held-while-stopped",
    title: "refused midway: another program holds the database once the backend is stopped (allowed location)",
    rule: "3",
    now: "green",
    run: async (at) => {
      const databasePath = oldDatabase(join(at.local, NAME));
      // Any database a product connection has opened already has its lock file; the restore must add nothing to it.
      writeFileSync(`${databasePath}.name-lock`, "");
      let holder;
      try {
        return await app(
          at,
          {
            databasePath,
            source: oldBackup(at),
            storage: nativeStorage(),
            whileStopped: () => {
              holder = new DatabaseSync(databasePath);
              holder.exec("BEGIN IMMEDIATE");
            },
          },
          "agents-running",
        );
      } finally {
        holder?.close();
      }
    },
  },
  ...RISKS.map((risk) => ({
    id: `policy-${risk}`,
    title: `the policy table's row for ${risk}, read through allowMigrationFor`,
    rule: "4",
    now: allowMigrationFor(true, risk) ? "green" : "red",
    run: (at) => {
      const databasePath = oldDatabase(join(at.local, NAME));
      const expected = allowMigrationFor(true, risk) ? "restored" : LOCATION_REASON;
      return app(at, { databasePath, source: oldBackup(at), storage: fixedStorage(risk) }, expected);
    },
  })),
  {
    id: "explained-first",
    title: "the refusal comes before the confirmation and the stop, says why, and offers the copy",
    rule: "1",
    now: "red",
    run: async (at) => {
      const request = { databasePath: hardLinked(at), source: oldBackup(at), storage: nativeStorage() };
      const outcome = await restoreInApp({ world: at, ...request });
      const text = outcome.ok ? "" : (runFailureText(restoreMessages("zh-TW"), outcome.result) ?? "");
      return [
        outcome.events.length > 0 && `steps before the refusal: ${outcome.events.join(", ")}`,
        !text.includes(shellMessages("zh-TW").actionCopyAndMigrate) && "the text does not offer the copy",
      ].filter(Boolean);
    },
  },
  {
    id: "way-out-works",
    title: "the way out: the App's own copy of the old backup into a local folder is updated there",
    rule: "1",
    now: "green",
    run: async (at) => {
      const databasePath = oldDatabase(join(at.cloud, NAME));
      const source = oldBackup(at);
      const copy = join(at.local, "work-intelligence-local.sqlite");
      const before = snapshot(at.root);
      const copied = await copyDatabaseConsistently(source, copy);
      const atCopy = versionOf(copy);
      // What the App's start on the copy does with `allowSchemaMigration`: opens it, and opening updates it.
      new storage.WorkIntelligenceStore(copy, { backup: { directory: at.backups } }).close();
      const changed = difference(before, snapshot(at.root)).filter((line) => !/^\+ (local|backups)\//.test(line));
      return [
        copied.status !== "ok" && `the copy failed: ${copied.status}`,
        atCopy === LATEST && "the copy was not of the old format",
        versionOf(copy) !== LATEST && "the copy was not updated",
        versionOf(databasePath) === LATEST && "the blocked database was updated",
        changed.length > 0 && `the original or the backup changed: ${changed.join("; ")}`,
      ].filter(Boolean);
    },
  },
  {
    id: "cli-old-hard-link",
    title: "CLI: old backup over a hard-linked database",
    rule: "1,3,4",
    now: "red",
    run: (at) => cli(at, hardLinked(at), oldBackup(at), LOCATION_REASON),
  },
  {
    id: "cli-current-hard-link",
    title: "CLI: current backup over a hard-linked database",
    rule: "2",
    now: "green",
    run: (at) => cli(at, hardLinked(at), currentBackup(at), "restored"),
  },
  {
    id: "cli-old-local",
    title: "CLI: old backup over an ordinary local database",
    rule: "1",
    now: "green",
    run: (at) => cli(at, oldDatabase(join(at.local, NAME)), oldBackup(at), "restored"),
  },
];

const args = process.argv.slice(2);
const baseline = args.includes("--baseline");
const only = args
  .find((arg) => arg.startsWith("--only="))
  ?.slice("--only=".length)
  .split(",");
const chosen = CASES.filter(({ id }) => !only || only.includes(id));
const results = new Map();
const waiting = [...chosen];
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const wrong = await Promise.resolve()
        .then(() => next.run(world()))
        .catch((error) => [`the case itself failed: ${error.stack}`]);
      results.set(next.id, wrong);
    }
  }),
);

let unexpected = 0;
for (const { id, title, rule, now } of chosen) {
  const wrong = results.get(id);
  const result = wrong.length ? "red" : "green";
  if (result !== now) unexpected += 1;
  console.log(`${result.padEnd(5)} (before the fix: ${now.padEnd(5)}) [${rule}] ${id}: ${title}`);
  for (const line of wrong) console.log(`        ${line}`);
}
const red = chosen.filter(({ id }) => results.get(id).length > 0).length;
console.log(
  `\n${chosen.length} cases: ${chosen.length - red} green, ${red} red; ${unexpected} differ from the record before the fix`,
);
console.log(`node ${process.version}, sqlite ${process.versions.sqlite}, ${process.platform}-${process.arch}`);
process.exitCode = chosen.length > 0 && (baseline ? unexpected : red) === 0 ? 0 : 1;
