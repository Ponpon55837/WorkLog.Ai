import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  initializeWorkIntelligenceDatabase,
  restoreDatabase,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION, schemaMigrationSql } from "../../packages/storage/src/schema-migrations.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

const MAX_HOLD_MS = 120_000;

type Hold = (inTransaction: boolean) => never;

const [role, databasePath, backupDirectory, restoreSource, signalPath] = process.argv.slice(2) as [
  string,
  string,
  string,
  string | undefined,
  string | undefined,
];

function finish(): void {
  process.send?.({ type: "done" }, () => process.exit(0));
}

const hold: Hold = (inTransaction) => {
  process.send?.({ type: "mid", inTransaction });
  const started = Date.now();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  // A test that dies without killing its worker must not leave it behind.
  while (Date.now() - started < MAX_HOLD_MS) Atomics.wait(cell, 0, 0, 1000);
  process.exit(3);
};

/** Nothing before the columns the text is generated from are there. */
function latestMigrationSql(db: DatabaseSync): string | undefined {
  try {
    return schemaMigrationSql(LATEST_SCHEMA_VERSION, db);
  } catch {
    return undefined;
  }
}

function wrappedForMigration(db: DatabaseSync): DatabaseSync {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (property === "exec") {
        return (sql: string) => {
          const result = target.exec(sql);
          // The migration's text is generated from the tables and is the same after it ran.
          if (target.isTransaction && sql === latestMigrationSql(target)) hold(true);
          return result;
        };
      }
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** Waits inside the restore for the test to write "continue" or "fail" to `path`; the restore is synchronous, so no IPC. */
function awaitSignal(path: string): string {
  process.send?.({ type: "mid", inTransaction: false });
  const started = Date.now();
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() - started < MAX_HOLD_MS) {
    if (existsSync(path)) return readFileSync(path, "utf8");
    Atomics.wait(cell, 0, 0, 10);
  }
  process.exit(3);
}

/** The pre-migration backup reads through its own connection, so the hold is installed on every connection. */
function holdAfterSnapshotCopy(hold: (inTransaction: boolean) => void): void {
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql);
    if (!sql.startsWith("VACUUM INTO")) return statement;
    const connection = this;
    return new Proxy(statement, {
      get(statementTarget, statementProperty) {
        const member = Reflect.get(statementTarget, statementProperty, statementTarget) as unknown;
        if (statementProperty !== "run") return typeof member === "function" ? member.bind(statementTarget) : member;
        return (...parameters: never[]) => {
          const result = statementTarget.run(...parameters);
          hold(connection.isTransaction);
          return result;
        };
      },
    });
  };
}

/** Keeps the file to itself from before the switch to WAL until told, as a slow disk makes the switch do. */
function pauseInSwitchToWal(path: string): void {
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    if (sql === "PRAGMA journal_mode = WAL" && this.location() === databasePath) {
      const held = new DatabaseSync(databasePath);
      held.exec("BEGIN EXCLUSIVE");
      awaitSignal(path);
      held.close();
    }
    return prepare.call(this, sql);
  };
}

if (role === "open-store") {
  process.send?.({ type: "ready" });
  process.once("message", () => {
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } });
    store.close();
    finish();
  });
} else if (role === "hold-migration" || role === "hold-backup") {
  const db = new DatabaseSync(databasePath);
  if (role === "hold-backup") holdAfterSnapshotCopy(hold);
  initializeWorkIntelligenceDatabase(role === "hold-migration" ? wrappedForMigration(db) : db, databasePath, {
    directory: backupDirectory,
  });
  db.close();
  finish();
} else if ((role === "pause-upgrade" || role === "pause-switch") && signalPath) {
  if (role === "pause-upgrade") holdAfterSnapshotCopy(() => void awaitSignal(signalPath));
  else pauseInSwitchToWal(signalPath);
  new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } }).close();
  finish();
} else if (role === "hold-restore" && restoreSource) {
  restoreDatabase({
    source: restoreSource,
    databasePath,
    upgradeAllowedAt: databaseName(databasePath),
    backup: { directory: backupDirectory },
    initializeStaging: (staging) => {
      initializeWorkIntelligenceDatabase(staging, ":memory:");
      hold(false);
    },
  });
  finish();
} else if (role === "pause-restore" && restoreSource && signalPath) {
  try {
    const result = restoreDatabase({
      source: restoreSource,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      backup: { directory: backupDirectory },
      initializeStaging: (staging) => {
        initializeWorkIntelligenceDatabase(staging, ":memory:");
        if (awaitSignal(signalPath) === "fail") throw new Error("told to stop before its swap");
      },
    });
    process.send?.({ type: "outcome", restored: result.projects }, () => process.exit(0));
  } catch (error) {
    const { message, code } = error as Error & { code?: unknown };
    process.send?.({ type: "outcome", failed: message, ...(code === undefined ? {} : { code }) }, () =>
      process.exit(0),
    );
  }
} else {
  throw new Error(`Unknown worker role: ${String(role)}`);
}
