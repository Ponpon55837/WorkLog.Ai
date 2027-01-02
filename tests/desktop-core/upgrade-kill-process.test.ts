import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileOperationJournalStore,
  InMemoryOperationJournalStore,
  OperationJournal,
  runStartupRecovery,
  type DatabaseIdentityRecord,
  type ProbeReport,
} from "../../packages/desktop-core/src/index.js";
import { listDatabaseBackups } from "../../packages/storage/src/backup.js";
import { databaseName, isLongWriteAnnounced } from "../../packages/storage/src/database-open.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { INTERRUPTED_UPGRADE_FROM, migrationsAfter } from "../helpers/schema-versions.js";
import { BarrierSandbox, freePort, REPOSITORY_ROOT, type Waiter } from "../helpers/old-writer-barrier.js";
import { makeClock, newInput } from "./operations-helpers.js";
import { betweenPolls } from "../helpers/waits.js";

// G1/M2 at the COMMIT boundary, with the real desktop child killed by SIGKILL (TerminateProcess on Windows) at two
// points of an approved upgrade: inside its transaction before COMMIT, and after COMMIT before the App reads `ready`.
// The App's start-up recovery then reads the file through a real child's preflight, as `recoverAtStartup` does, and the
// next start runs on the same file. Fictional data only.
const ENTRY = join(REPOSITORY_ROOT, "tests/helpers/desktop-child-entry.ts");
const HOLD_ENTRY = join(REPOSITORY_ROOT, "tests/helpers/desktop-child-upgrade-hold-entry.ts");
const RUN_ID = "synthetic-run-id-0123456789abcdef-upgrade";
const OLD_VERSION = INTERRUPTED_UPGRADE_FROM;
const sandboxes: BarrierSandbox[] = [];

interface Preflight {
  status: string;
  identity?: DatabaseIdentityRecord;
  schemaVersion?: number;
  compatibility?: string;
}

interface FileState {
  version: number;
  userVersion: number;
  migrations: Array<{ version: number; applied_at: string }>;
  integrity: string;
}

function readFileState(path: string): FileState {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      version: (db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as { v: number }).v,
      userVersion: (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      migrations: db.prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version").all() as Array<{
        version: number;
        applied_at: string;
      }>,
      integrity: (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check,
    };
  } finally {
    db.close();
  }
}

/** Every table's row count, to show a copy holds the rows of the state it was made from. */
function rowCounts(path: string): Array<[string, number]> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' ORDER BY name")
      .all() as Array<{ name: string }>;
    return tables.map(({ name }) => [
      name,
      (db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n,
    ]);
  } finally {
    db.close();
  }
}

function setup() {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  createOldSchemaDatabase(sandbox.databasePath, sandbox.projectRoot);
  const backupDirectory = join(sandbox.root, "backups");
  const migrationBackups = () =>
    listDatabaseBackups(sandbox.databasePath, backupDirectory).filter((backup) => backup.kind === "migration");
  /** Each upgrade backup's name and bytes. */
  const backupFiles = () =>
    new Map(migrationBackups().map(({ fileName }) => [fileName, readFileSync(join(backupDirectory, fileName))]));
  return { sandbox, backupDirectory, migrationBackups, backupFiles };
}

async function preflight(child: Waiter, path: string): Promise<Preflight> {
  await child.waitFor("hello");
  child.send({ type: "preflight", path });
  return child.waitFor<Preflight & { type: string }>("preflight-result");
}

async function sendStart(child: Waiter, path: string, identity: DatabaseIdentityRecord, backupDirectory: string) {
  child.send({ type: "start", runId: RUN_ID, port: await freePort(), database: { path, identity }, backupDirectory });
}

async function kill(child: Waiter): Promise<void> {
  child.markKilled();
  child.child.kill("SIGKILL");
  await child.exited;
}

async function waitUntil(what: string, holds: () => boolean): Promise<void> {
  const started = Date.now();
  while (!holds()) {
    if (Date.now() - started > 60_000) throw new Error(`no ${what} within 60 s`);
    await betweenPolls(20);
  }
}

const waitForFile = (path: string): Promise<void> => waitUntil(path, () => existsSync(path));

/** The journal as the App leaves it when it is ended mid-start: in progress, STARTING, the upgrade marked. */
async function journalOfKilledApp(identity: DatabaseIdentityRecord): Promise<OperationJournal> {
  const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
  await journal.begin(
    newInput({ kind: "restart", previousOwner: "MANAGED", selectedDb: identity, schemaVersionAtStart: null }),
  );
  for (const phase of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-1", phase);
  await journal.markMigrationStarted("op-1", OLD_VERSION);
  return journal;
}

const FENCE_RUN_ID = "synthetic-upgrade-run-0123456789-fence";

/**
 * The App's side of a fenced start, as `ManagedBackendService` and the supervisor do it: the run is recorded in the
 * journal file (`beforeStart`), then `start` names the journal and the run (`upgradeFence`).
 */
async function fencedStart(sandbox: BarrierSandbox, child: Waiter, identity: DatabaseIdentityRecord, backups: string) {
  const journalPath = join(sandbox.root, "operations.json");
  const journal = new OperationJournal(new FileOperationJournalStore(journalPath), makeClock());
  await journal.begin(
    newInput({ kind: "restart", previousOwner: "MANAGED", selectedDb: identity, schemaVersionAtStart: null }),
  );
  for (const phase of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-1", phase);
  await journal.markMigrationStarted("op-1", OLD_VERSION, { id: FENCE_RUN_ID, databasePath: identity.realPath });
  child.send({
    type: "start",
    runId: RUN_ID,
    port: await freePort(),
    database: { path: sandbox.databasePath, identity },
    backupDirectory: backups,
    upgradeFence: { journalPath, runId: FENCE_RUN_ID },
  });
  return journal;
}

/** The settled read start-up recovery makes (M-1): the version read while holding the write lock, with nothing written. */
async function settledPreflight(child: Waiter, path: string): Promise<Preflight> {
  child.send({ type: "preflight", path, settled: true });
  return child.waitFor<Preflight & { type: string }>("preflight-result");
}

/**
 * Start-up recovery as `recoverAtStartup` runs it for a record that awaits the upgrade's ending: the run revoked in the
 * journal, then one read under the write lock, then the decision on that version. `revoked` runs between the first two.
 */
async function fencedRecovery(sandbox: BarrierSandbox, journal: OperationJournal, revoked?: () => void) {
  const record = (await journal.get("op-1"))!;
  if (record.upgradeRun) await journal.revokeUpgradeRun("op-1");
  revoked?.();
  const child = sandbox.spawnIpc(ENTRY);
  await child.waitFor("hello");
  const seen = await settledPreflight(child, record.upgradeRun?.databasePath ?? sandbox.databasePath);
  const version = seen.status === "ok" ? (seen.schemaVersion ?? null) : null;
  const report: ProbeReport = {
    oldServiceRegistered: false,
    oldServiceEnabled: false,
    oldServiceRunning: false,
    desktopChild: { running: false, identityVerified: false },
    dbSchemaVersion: version,
    dbIdentity: seen.status === "ok" ? (seen.identity ?? null) : null,
    migrationEvidence: false,
    settingsPort: 43_219,
    settingsState: "active",
    ...(record.upgradeRun ? { upgradeTargetInSettings: true } : {}),
  };
  const recovery = await runStartupRecovery({
    journal,
    probe: () => report,
    copyState: async () => "absent",
    log: () => undefined,
  });
  return { child, seen, version, recovery, record: await journal.get("op-1") };
}

/** Start-up recovery with the file read by a fresh child's read-only preflight; that child then serves the next start. */
async function recoverAndRestart(sandbox: BarrierSandbox, journal: OperationJournal) {
  const child = sandbox.spawnIpc(ENTRY);
  const seen = await preflight(child, sandbox.databasePath);
  const report: ProbeReport = {
    oldServiceRegistered: false,
    oldServiceEnabled: false,
    oldServiceRunning: false,
    desktopChild: { running: false, identityVerified: false },
    dbSchemaVersion: seen.status === "ok" ? (seen.schemaVersion ?? null) : null,
    dbIdentity: seen.status === "ok" ? (seen.identity ?? null) : null,
    migrationEvidence: false,
    settingsPort: 43_219,
    settingsState: "active",
  };
  const recovery = await runStartupRecovery({
    journal,
    probe: () => report,
    copyState: async () => "absent",
    log: () => undefined,
  });
  return { child, seen, recovery, record: await journal.get("op-1") };
}

afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.stopAll()));
});

describe("an approved upgrade whose child is killed (G1/M2, COMMIT boundary)", () => {
  it("before COMMIT: the file is the whole old version, recovery offers the upgrade again and it runs once", async () => {
    const { sandbox, backupDirectory, migrationBackups, backupFiles } = setup();
    const before = readFileState(sandbox.databasePath);
    const rows = rowCounts(sandbox.databasePath);
    expect(before.version).toBe(OLD_VERSION);
    const marker = join(sandbox.root, "held-before-commit");

    const held = sandbox.spawnIpc(HOLD_ENTRY, [], { WI_TEST_UPGRADE_HOLD_MARKER: marker });
    const first = await preflight(held, sandbox.databasePath);
    expect(first).toMatchObject({ status: "ok", schemaVersion: OLD_VERSION, compatibility: "older-needs-migration" });
    await sendStart(held, sandbox.databasePath, first.identity!, backupDirectory);
    await waitForFile(marker);
    expect(Number(readFileSync(marker, "utf8"))).toBe(held.child.pid);
    await kill(held);

    // Nothing of the transaction is in the file: same rows, same user_version, whole.
    expect(readFileState(sandbox.databasePath)).toEqual(before);
    expect(migrationBackups()).toHaveLength(1);
    const firstCopy = backupFiles();

    const journal = await journalOfKilledApp(first.identity!);
    const { child, seen, recovery, record } = await recoverAndRestart(sandbox, journal);
    expect(seen).toMatchObject({ schemaVersion: OLD_VERSION, compatibility: "older-needs-migration" });
    expect(recovery).toEqual({ closed: 1, holdStart: false });
    expect(record).toMatchObject({ status: "interrupted", phase: "MANAGED" });
    expect(record?.recoveryNotice?.kind).toBe("upgrade-interrupted");

    // The next approved start upgrades the same file, once.
    await sendStart(child, sandbox.databasePath, seen.identity!, backupDirectory);
    await child.waitFor("database-opened");
    expect(await child.waitFor("ready")).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION });
    const after = readFileState(sandbox.databasePath);
    expect(after).toMatchObject({ version: LATEST_SCHEMA_VERSION, integrity: "ok" });
    expect(after.migrations.map((row) => row.version)).toEqual([
      ...before.migrations.map((row) => row.version),
      ...migrationsAfter(OLD_VERSION),
    ]);
    // The retry used the copy of the same state: the same one file, byte for byte, and it restores that state.
    expect(backupFiles()).toEqual(firstCopy);
    const copy = join(backupDirectory, [...firstCopy.keys()][0]!);
    expect(readFileState(copy)).toEqual(before);
    expect(rowCounts(copy)).toEqual(rows);
  }, 120_000);

  it("before COMMIT, then the data changes: the retry writes a second copy and leaves the first as it was", async () => {
    const { sandbox, backupDirectory, backupFiles } = setup();
    const marker = join(sandbox.root, "held-before-commit");
    const held = sandbox.spawnIpc(HOLD_ENTRY, [], { WI_TEST_UPGRADE_HOLD_MARKER: marker });
    const first = await preflight(held, sandbox.databasePath);
    await sendStart(held, sandbox.databasePath, first.identity!, backupDirectory);
    await waitForFile(marker);
    await kill(held);
    const firstCopy = backupFiles();
    expect(firstCopy.size).toBe(1);

    const writer = new DatabaseSync(sandbox.databasePath);
    writer.exec("UPDATE projects SET name = 'Changed after the interrupted upgrade'");
    writer.close();

    const journal = await journalOfKilledApp(first.identity!);
    const { child, seen } = await recoverAndRestart(sandbox, journal);
    await sendStart(child, sandbox.databasePath, seen.identity!, backupDirectory);
    expect(await child.waitFor("ready")).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION });

    const both = backupFiles();
    expect(both.size).toBe(2);
    for (const [name, bytes] of firstCopy) expect(both.get(name)).toEqual(bytes);
  }, 120_000);

  it("after COMMIT, before ready reaches the App: the file is the whole new version, accepted without a second upgrade", async () => {
    const { sandbox, backupDirectory, migrationBackups } = setup();
    const child = sandbox.spawnIpc(ENTRY);
    const first = await preflight(child, sandbox.databasePath);
    expect(first).toMatchObject({ schemaVersion: OLD_VERSION, compatibility: "older-needs-migration" });
    await sendStart(child, sandbox.databasePath, first.identity!, backupDirectory);
    // `database-opened` is sent once the store opened the file, so after COMMIT; the App reads nothing after it.
    await child.waitFor("database-opened");
    await kill(child);

    const committed = readFileState(sandbox.databasePath);
    expect(committed).toMatchObject({ version: LATEST_SCHEMA_VERSION, integrity: "ok" });
    expect(migrationBackups()).toHaveLength(1);

    const journal = await journalOfKilledApp(first.identity!);
    const { child: next, seen, recovery, record } = await recoverAndRestart(sandbox, journal);
    expect(seen).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION, compatibility: "current" });
    expect(recovery).toEqual({ closed: 1, holdStart: false });
    expect(record).toMatchObject({ status: "interrupted", phase: "MANAGED", recoveryPolicy: "repair-only" });
    expect(record?.recoveryNotice?.kind).toBe("upgrade-finished");

    await sendStart(next, sandbox.databasePath, seen.identity!, backupDirectory);
    expect(await next.waitFor("ready")).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION });
    // No second migration and no second upgrade backup.
    expect(readFileState(sandbox.databasePath).migrations).toEqual(committed.migrations);
    expect(migrationBackups()).toHaveLength(1);
  }, 120_000);
});

describe("start-up recovery while another process still writes: the upgrade fence (M-1, B32 round 3)", () => {
  it("the child took the lock first: recovery revokes, waits for its COMMIT and ends on the committed branch", async () => {
    const { sandbox, backupDirectory, migrationBackups } = setup();
    const marker = join(sandbox.root, "held-then-continued");
    const held = sandbox.spawnIpc(HOLD_ENTRY, [], {
      WI_TEST_UPGRADE_HOLD_MARKER: marker,
      WI_TEST_UPGRADE_HOLD_MS: "3000",
    });
    const first = await preflight(held, sandbox.databasePath);
    const journal = await fencedStart(sandbox, held, first.identity!, backupDirectory);
    // Past the fence and inside its transaction: the hold is at the last migration's row.
    await waitForFile(marker);
    // The App dies: its end of the channel goes away and the child is not killed.
    held.markKilled();
    held.child.disconnect();

    const { child, version, recovery, record } = await fencedRecovery(sandbox, journal);
    // The revocation came too late for this child, and the settled read could only take the lock after its COMMIT.
    expect(record?.upgradeRun?.revoked).toBe(true);
    expect(existsSync(`${marker}.continued`)).toBe(true);
    expect(version).toBe(LATEST_SCHEMA_VERSION);
    expect(recovery).toEqual({ closed: 1, holdStart: false });
    expect(record).toMatchObject({ status: "interrupted", phase: "MANAGED", recoveryPolicy: "repair-only" });
    expect(record?.recoveryNotice?.kind).toBe("upgrade-finished");
    // The orphan closes after its COMMIT, checkpointing under the file's exclusive lock; read the file once it is gone.
    await held.exited;
    expect(readFileState(sandbox.databasePath)).toMatchObject({ version: LATEST_SCHEMA_VERSION, integrity: "ok" });
    expect(migrationBackups()).toHaveLength(1);
    child.send({ type: "shutdown" });
  }, 120_000);

  it("recovery revoked first: the queued child reads the revocation under the lock, writes nothing and exits", async () => {
    const { sandbox, backupDirectory, migrationBackups } = setup();
    const before = readFileState(sandbox.databasePath);
    // Another writer holds the lock, so the upgrade child queues for it before its transaction begins.
    const writer = new DatabaseSync(sandbox.databasePath);
    writer.exec("BEGIN IMMEDIATE");
    const upgrade = sandbox.spawnIpc(ENTRY);
    const first = await preflight(upgrade, sandbox.databasePath);
    const journal = await fencedStart(sandbox, upgrade, first.identity!, backupDirectory);
    // An upgrade announces itself right before it queues for the lock.
    await waitUntil("announced upgrade", () => isLongWriteAnnounced(databaseName(sandbox.databasePath)));
    upgrade.markKilled();
    upgrade.child.disconnect();

    // The writer lets go once the revocation is in the journal, however long that write takes. The child and the
    // settled read then take the lock in either order: both orders end with the file untouched.
    const { child, version, recovery, record } = await fencedRecovery(sandbox, journal, () => {
      writer.exec("ROLLBACK");
      writer.close();
    });
    await upgrade.exited;

    expect(record?.upgradeRun?.revoked).toBe(true);
    expect(version).toBe(OLD_VERSION);
    expect(recovery).toEqual({ closed: 1, holdStart: false });
    expect(record).toMatchObject({ status: "interrupted", phase: "MANAGED" });
    expect(record?.recoveryNotice?.kind).toBe("upgrade-interrupted");
    // The revoked child changed nothing, not even a backup: the fence is read before the backup is written.
    expect(readFileState(sandbox.databasePath)).toEqual(before);
    expect(migrationBackups()).toHaveLength(0);
    child.send({ type: "shutdown" });
  }, 120_000);

  it("a writer holding the lock for a moment (an MCP write): recovery waits for it and goes on, without repair", async () => {
    const { sandbox, backupDirectory } = setup();
    const held = sandbox.spawnIpc(HOLD_ENTRY, [], { WI_TEST_UPGRADE_HOLD_MARKER: join(sandbox.root, "held") });
    const first = await preflight(held, sandbox.databasePath);
    await sendStart(held, sandbox.databasePath, first.identity!, backupDirectory);
    await waitForFile(join(sandbox.root, "held"));
    await kill(held);
    const before = readFileState(sandbox.databasePath);

    // Another process takes the write lock and keeps it for a moment, as an MCP server's write transaction does.
    const writer = new DatabaseSync(sandbox.databasePath);
    writer.exec("BEGIN IMMEDIATE");
    let released = 0;
    const release = setTimeout(() => {
      writer.exec("ROLLBACK");
      writer.close();
      released = Date.now();
    }, 1_500);

    const journal = await journalOfKilledApp(first.identity!);
    const { seen, version, recovery, record } = await fencedRecovery(sandbox, journal);
    clearTimeout(release);
    expect(released).toBeGreaterThan(0);
    expect(seen).toMatchObject({ status: "ok", schemaVersion: OLD_VERSION });
    expect(version).toBe(OLD_VERSION);
    expect(recovery).toEqual({ closed: 1, holdStart: false });
    expect(record).toMatchObject({ status: "interrupted", phase: "MANAGED" });
    expect(record?.recoveryNotice?.kind).toBe("upgrade-interrupted");
    // The settled read took the lock and gave it back without writing anything.
    expect(readFileState(sandbox.databasePath)).toEqual(before);
  }, 120_000);
});
