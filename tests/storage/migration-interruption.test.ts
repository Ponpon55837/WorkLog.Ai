import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  backupDatabase,
  backupDatabaseBeforeMaintenance,
  backupBeforeWrite,
  listDatabaseBackups,
  MIGRATION_BACKUP_KEEP,
  restoreDatabase,
  type BackupRetentionOptions,
  type BackupWriteOptions,
} from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fingerprintDatabase, type FingerprintOptions } from "../helpers/database-fingerprint.js";
import { BarrierSandbox, inspectDatabase, type Waiter } from "../helpers/old-writer-barrier.js";
import { listViolations } from "../helpers/list-invariant.js";
import { copyDatabaseFile, createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { INTERRUPTED_UPGRADE_FROM } from "../helpers/schema-versions.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

// Real child processes are killed with SIGKILL (TerminateProcess on Windows) at known points of the pre-migration
// backup, the migration transaction and a restore, and at random moments of the unmodified production path. Every case
// ends with the same checks: the database is whole, no half-written backup is published, and the next open finishes
// the upgrade with the content an uninterrupted upgrade gives. Fictional data only. The seed reproduces the delays and
// plan shapes, not the exact wall-clock moments at which a kill lands.
const WORKER = join(import.meta.dirname, "../helpers/migration-interruption-worker.ts");
const OLD_VERSION = INTERRUPTED_UPGRADE_FROM;
const UPGRADE_COMPARISON: FingerprintOptions = { excludeTables: ["schema_migrations"] };
/** Columns a restore replaces on purpose: a fresh database id and both revision counters bumped. */
const RESTORE_COMPARISON: FingerprintOptions = {
  excludeTables: ["schema_migrations"],
  ignoreColumns: { change_revisions: ["database_id", "data_revision", "audit_revision"] },
};
const KILL_ITERATIONS = parseKillIterations(process.env.WI_MIGRATION_KILL_ITERATIONS);
const KILL_BATCH_SIZE = 5;
const KILL_SEED = Number(process.env.WI_MIGRATION_KILL_SEED ?? Math.floor(Math.random() * 2 ** 31));
/**
 * A batch's time is bounded by its own work, not by a series-wide clock: every kill delay is drawn below the window,
 * and the window is 1.5 times one uninterrupted upgrade measured on the same machine in the same batch. A batch is
 * therefore about `KILL_BATCH_SIZE x (window + one upgrade)` plus its checks, and this timeout only catches a hang.
 */
const KILL_BATCH_TIMEOUT_MS = 90_000;
const SOURCE_DATABASE = process.env.WI_MIGRATION_SOURCE_DB;

let sandbox: BarrierSandbox;
let sourcePath: string;
let counter = 0;

function parseKillIterations(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 20;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`WI_MIGRATION_KILL_ITERATIONS must be a positive integer (got "${raw}").`);
  }
  return value;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function place(name: string): { databasePath: string; backupDirectory: string } {
  counter += 1;
  const directory = join(sandbox.root, `${name}-${counter}`);
  mkdirSync(directory, { recursive: true });
  return { databasePath: join(directory, "work-intelligence.sqlite"), backupDirectory: join(directory, "backups") };
}

function copyOfSource(name: string): { databasePath: string; backupDirectory: string } {
  const location = place(name);
  copyDatabaseFile(sourcePath, location.databasePath);
  return location;
}

function openAndClose(location: { databasePath: string; backupDirectory: string }): void {
  const store = new WorkIntelligenceStore(location.databasePath, { backup: { directory: location.backupDirectory } });
  store.close();
}

function worker(role: string, location: { databasePath: string; backupDirectory: string }, extra?: string): Waiter {
  return sandbox.spawnIpc(WORKER, [role, location.databasePath, location.backupDirectory, ...(extra ? [extra] : [])]);
}

async function killWhenHeld(role: string, location: { databasePath: string; backupDirectory: string }, extra?: string) {
  const child = worker(role, location, extra);
  const mid = await child.waitFor<{ type: "mid"; inTransaction: boolean }>("mid");
  child.child.kill("SIGKILL");
  await child.exited;
  return { mid, pid: child.child.pid };
}

function stagingEntries(directory: string): string[] {
  return existsSync(directory) ? readdirSync(directory).filter((name) => name.startsWith(".wi-")) : [];
}

function publishedBackups(location: { databasePath: string; backupDirectory: string }) {
  return listDatabaseBackups(location.databasePath, location.backupDirectory);
}

function quickCheck(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check;
  } finally {
    db.close();
  }
}

function uninterruptedUpgrade(): ReturnType<typeof fingerprintDatabase> {
  const location = copyOfSource("reference");
  openAndClose(location);
  return fingerprintDatabase(location.databasePath, UPGRADE_COMPARISON);
}

beforeAll(() => {
  sandbox = new BarrierSandbox();
  if (SOURCE_DATABASE) {
    sourcePath = SOURCE_DATABASE;
  } else {
    sourcePath = join(sandbox.root, "source", "work-intelligence.sqlite");
    createOldSchemaDatabase(sourcePath, join(sandbox.root, "source", "orchard"));
  }
}, 60_000);

afterEach(async () => {
  await sandbox.stopAll();
});

afterAll(() => {
  rmSync(sandbox.root, { recursive: true, force: true });
});

describe("an upgrade killed at a known point", () => {
  it("killed inside the migration transaction: old schema intact, one valid backup, next open finishes", async () => {
    const reference = uninterruptedUpgrade();
    const sourceContent = fingerprintDatabase(sourcePath);
    const location = copyOfSource("mid-migration");

    const { mid } = await killWhenHeld("hold-migration", location);

    expect(mid.inTransaction).toBe(true);
    const after = inspectDatabase(location.databasePath);
    expect(after.integrity).toBe("ok");
    expect(after.highestMigration).toBe(OLD_VERSION);
    expect(fingerprintDatabase(location.databasePath)).toEqual(sourceContent);
    const backups = publishedBackups(location);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ kind: "migration" });
    const backupPath = join(location.backupDirectory, backups[0]!.fileName);
    expect(quickCheck(backupPath)).toBe("ok");
    expect(fingerprintDatabase(backupPath)).toEqual(sourceContent);
    expect(stagingEntries(location.backupDirectory)).toEqual([]);

    openAndClose(location);

    expect(inspectDatabase(location.databasePath)).toMatchObject({
      integrity: "ok",
      highestMigration: LATEST_SCHEMA_VERSION,
    });
    expect(fingerprintDatabase(location.databasePath, UPGRADE_COMPARISON)).toEqual(reference);
  });

  it("killed while the lists' rows are being placed: rows untouched, and the next open places every list", async () => {
    const location = copyOfSource("mid-placing");
    const raw = new DatabaseSync(location.databasePath);
    raw.exec(`UPDATE sessions SET work_summary_json =
      json_set(work_summary_json, '$.nextSteps', json('["Graft the plum","Stake the fig","Graft the plum"]'))`);
    raw.close();
    const sourceContent = fingerprintDatabase(location.databasePath);

    const { mid } = await killWhenHeld("hold-migration", location);

    expect(mid.inTransaction).toBe(true);
    expect(fingerprintDatabase(location.databasePath)).toEqual(sourceContent);

    openAndClose(location);

    const upgraded = new DatabaseSync(location.databasePath, { readOnly: true });
    try {
      expect(listViolations(upgraded)).toEqual([]);
      expect(upgraded.prepare("SELECT COUNT(*) AS count FROM outstanding_items").get()).toEqual({ count: 9 });
    } finally {
      upgraded.close();
    }
  });

  it("killed in four retries in a row (the App quit each time): only the upgrade's own backups turn over (#667)", async () => {
    const location = copyOfSource("retried");
    const raw = new DatabaseSync(location.databasePath);
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
    // These writers take retention options only; the time is passed through to name the files in order.
    const timed = (options: BackupWriteOptions): BackupRetentionOptions => options;
    const directory = location.backupDirectory;
    const users = [
      backupDatabase(raw, location.databasePath, { directory, kind: "manual", now: at(1) }),
      backupBeforeWrite(raw, location.databasePath, "project_deletion", timed({ directory, now: at(2) })).keep(),
      backupDatabaseBeforeMaintenance(raw, location.databasePath, timed({ directory, now: at(3) })),
    ].map((written) => written.created.fileName);
    raw.close();

    for (let retry = 0; retry < 4; retry += 1) {
      await killWhenHeld("hold-migration", location);
      expect(inspectDatabase(location.databasePath).highestMigration).toBe(OLD_VERSION);
      const names = publishedBackups(location).map((backup) => backup.fileName);
      expect(names).toEqual(expect.arrayContaining(users));
      // An attempt prunes what earlier attempts left down to the kept count before it writes its own snapshot, and
      // prunes again only when it ends (B32 round 4, MF-A): a killed attempt leaves at most one past the count.
      expect(publishedBackups(location).filter((backup) => backup.kind === "migration")).toHaveLength(
        Math.min(retry + 1, MIGRATION_BACKUP_KEEP + 1),
      );
    }
    openAndClose(location);

    expect(inspectDatabase(location.databasePath).highestMigration).toBe(LATEST_SCHEMA_VERSION);
    const kept = publishedBackups(location);
    expect(kept.map((backup) => backup.fileName)).toEqual(expect.arrayContaining(users));
    expect(kept.filter((backup) => backup.kind === "migration")).toHaveLength(MIGRATION_BACKUP_KEEP);
    expect(kept).toHaveLength(users.length + MIGRATION_BACKUP_KEEP);
    // Four killed upgrades and a full one: this only catches a hang.
  }, 30_000);

  it("killed while the pre-migration backup is being written: nothing published, then it is cleaned up and redone", async () => {
    const reference = uninterruptedUpgrade();
    const sourceContent = fingerprintDatabase(sourcePath);
    const location = copyOfSource("mid-backup");

    const { pid } = await killWhenHeld("hold-backup", location);

    expect(publishedBackups(location)).toEqual([]);
    expect(readdirSync(location.backupDirectory).filter((name) => name.endsWith(".sqlite"))).toEqual([]);
    const leftovers = stagingEntries(location.backupDirectory);
    expect(leftovers).toHaveLength(1);
    expect(leftovers[0]).toMatch(new RegExp(`^\\.wi-${pid}-\\d+-[0-9a-f-]{36}\\.tmp$`));
    expect(inspectDatabase(location.databasePath)).toMatchObject({ integrity: "ok", highestMigration: OLD_VERSION });
    expect(fingerprintDatabase(location.databasePath)).toEqual(sourceContent);

    openAndClose(location);

    expect(stagingEntries(location.backupDirectory)).toEqual([]);
    const backups = publishedBackups(location);
    expect(backups).toHaveLength(1);
    expect(fingerprintDatabase(join(location.backupDirectory, backups[0]!.fileName))).toEqual(sourceContent);
    expect(inspectDatabase(location.databasePath)).toMatchObject({
      integrity: "ok",
      highestMigration: LATEST_SCHEMA_VERSION,
    });
    expect(fingerprintDatabase(location.databasePath, UPGRADE_COMPARISON)).toEqual(reference);
  });
});

describe.each(Array.from({ length: Math.ceil(KILL_ITERATIONS / KILL_BATCH_SIZE) }, (_unused, batch) => batch))(
  "an upgrade killed at a random moment, batch %i",
  (batch) => {
    it(
      `leaves the database whole and finishes on the next open (seed ${KILL_SEED})`,
      async () => {
        const killLog: string[] = [];
        const sourceContent = fingerprintDatabase(sourcePath);
        const first = batch * KILL_BATCH_SIZE;
        const count = Math.min(KILL_BATCH_SIZE, KILL_ITERATIONS - first);
        const runs = Array.from({ length: count }, (_unused, index) => {
          const location = copyOfSource(`kill-${first + index}`);
          return { iteration: first + index, location, child: worker("open-store", location) };
        });
        await Promise.all(runs.map((run) => run.child.waitFor("ready")));
        // One uninterrupted upgrade in a worker both times the window and is the content every finished upgrade must
        // match.
        const calibration = copyOfSource("calibration");
        const timer = worker("open-store", calibration);
        await timer.waitFor("ready");
        const measuredFrom = performance.now();
        timer.send({ type: "go" });
        await timer.waitFor("done");
        const window = Math.max(25, (performance.now() - measuredFrom) * 1.5);
        const reference = fingerprintDatabase(calibration.databasePath, UPGRADE_COMPARISON);

        for (const run of runs) {
          const delay = seededRandom(KILL_SEED + run.iteration)() * window;
          run.child.send({ type: "go" });
          await new Promise((resolve) => setTimeout(resolve, delay));
          run.child.child.kill("SIGKILL");
          await run.child.exited;

          const state = inspectDatabase(run.location.databasePath);
          const outcome = state.highestMigration === LATEST_SCHEMA_VERSION ? "new" : "old";
          killLog.push(`#${run.iteration} delay=${delay.toFixed(1)}ms -> ${outcome}`);
          const context = `seed ${KILL_SEED}, iteration ${run.iteration}, delay ${delay.toFixed(1)} ms\n${killLog.join("\n")}`;
          expect(state.integrity, context).toBe("ok");
          expect([OLD_VERSION, LATEST_SCHEMA_VERSION], context).toContain(state.highestMigration);
          if (outcome === "old") {
            expect(fingerprintDatabase(run.location.databasePath), context).toEqual(sourceContent);
          } else {
            expect(fingerprintDatabase(run.location.databasePath, UPGRADE_COMPARISON), context).toEqual(reference);
          }
          for (const backup of publishedBackups(run.location)) {
            const backupPath = join(run.location.backupDirectory, backup.fileName);
            expect(quickCheck(backupPath), context).toBe("ok");
            expect(fingerprintDatabase(backupPath), context).toEqual(sourceContent);
          }

          openAndClose(run.location);

          expect(inspectDatabase(run.location.databasePath), context).toMatchObject({
            integrity: "ok",
            highestMigration: LATEST_SCHEMA_VERSION,
          });
          expect(fingerprintDatabase(run.location.databasePath, UPGRADE_COMPARISON), context).toEqual(reference);
        }
        console.info(
          `migration kill series seed ${KILL_SEED}, batch ${batch}, window ${window.toFixed(1)} ms\n${killLog.join("\n")}`,
        );
      },
      KILL_BATCH_TIMEOUT_MS,
    );
  },
);

describe("restoring the pre-migration backup after an upgrade", () => {
  function upgradedWithLaterRows() {
    const location = copyOfSource("restore");
    const store = new WorkIntelligenceStore(location.databasePath, { backup: { directory: location.backupDirectory } });
    try {
      store.addProject("Late Orchard", join(sandbox.root, "late-orchard"));
    } finally {
      store.close();
    }
    const backup = publishedBackups(location).find((entry) => entry.kind === "migration");
    if (!backup) throw new Error("The upgrade wrote no pre-migration backup.");
    return { ...location, backupPath: join(location.backupDirectory, backup.fileName) };
  }

  it("writes a safety snapshot first and returns to the upgraded content without the later rows", () => {
    const reference = (() => {
      const location = copyOfSource("restore-reference");
      openAndClose(location);
      return fingerprintDatabase(location.databasePath, RESTORE_COMPARISON);
    })();
    const location = upgradedWithLaterRows();
    const beforeRestore = fingerprintDatabase(location.databasePath);

    const result = restoreDatabase({
      source: location.backupPath,
      databasePath: location.databasePath,
      upgradeAllowedAt: databaseName(location.databasePath),
      backup: { directory: location.backupDirectory },
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });

    expect(result.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(result.safetyBackup).toBeDefined();
    const safetyPath = join(location.backupDirectory, result.safetyBackup!);
    expect(quickCheck(safetyPath)).toBe("ok");
    expect(fingerprintDatabase(safetyPath)).toEqual(beforeRestore);
    expect(inspectDatabase(location.databasePath)).toMatchObject({
      integrity: "ok",
      highestMigration: LATEST_SCHEMA_VERSION,
    });
    expect(inspectDatabase(location.databasePath).projectNames).not.toContain("Late Orchard");
    expect(fingerprintDatabase(location.databasePath, RESTORE_COMPARISON)).toEqual(reference);
    expect(stagingEntries(dirname(location.databasePath))).toEqual([]);
  });

  it("killed before it replaces the database: the live database is unchanged and the next restore cleans the staging copy", async () => {
    const location = upgradedWithLaterRows();
    const live = fingerprintDatabase(location.databasePath);

    const { mid, pid } = await killWhenHeld("hold-restore", location, location.backupPath);

    expect(mid.inTransaction).toBe(false);
    // The killed restore's copy is in its own directory, named with its process id, and nowhere else.
    const left = stagingEntries(dirname(location.databasePath));
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(new RegExp(`^\\.wi-${pid}-`));
    expect(existsSync(join(dirname(location.databasePath), left[0]!, basename(location.databasePath)))).toBe(true);
    expect(readdirSync(dirname(location.databasePath)).filter((name) => name.includes(".restoring"))).toEqual([]);
    expect(fingerprintDatabase(location.databasePath)).toEqual(live);
    expect(inspectDatabase(location.databasePath)).toMatchObject({
      integrity: "ok",
      highestMigration: LATEST_SCHEMA_VERSION,
    });
    // #659 M-r2: the safety backup is written under the name lock after the claim, so a restore killed while it builds
    // its copy has written none and touched nothing of the database.
    expect(publishedBackups(location).filter((entry) => entry.kind === "manual")).toHaveLength(0);
    openAndClose(location);
    expect(fingerprintDatabase(location.databasePath)).toEqual(live);

    const result = restoreDatabase({
      source: location.backupPath,
      databasePath: location.databasePath,
      upgradeAllowedAt: databaseName(location.databasePath),
      backup: { directory: location.backupDirectory },
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });

    expect(result.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(stagingEntries(dirname(location.databasePath))).toEqual([]);
    expect(inspectDatabase(location.databasePath).projectNames).not.toContain("Late Orchard");
  });
});
