import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { stillOpen } from "./still-open.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function oldDatabase() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-census-"));
  directories.push(root);
  const databasePath = join(root, "live.sqlite");
  createOldSchemaDatabase(databasePath, join(root, "orchard"));
  return { root, databasePath, backups: join(root, "backups") };
}

type Old = ReturnType<typeof oldDatabase>;

const upgradeBackups = (old: Old) => {
  try {
    return readdirSync(old.backups)
      .filter((name) => name.includes("pre-migration-v") && name.endsWith(".sqlite"))
      .sort();
  } catch {
    return [];
  }
};

const schemaOf = (databasePath: string) => {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version;
  } finally {
    db.close();
  }
};

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** One upgrade that ends before it commits: `failure` "unconfirmed" as an I/O error at COMMIT, "unchanged" before it. */
function failedUpgrade(old: Old, failure: "unconfirmed" | "unchanged") {
  const db = new DatabaseSync(old.databasePath);
  const exec = db.exec.bind(db);
  const written: string[][] = [];
  db.exec = (sql: string) => {
    if (failure === "unconfirmed" ? sql !== "COMMIT" : !/^\s*(CREATE|ALTER|DROP)\b/i.test(sql)) return exec(sql);
    written.push(upgradeBackups(old));
    if (failure === "unconfirmed") exec("ROLLBACK");
    throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 1034 });
  };
  let caught: unknown;
  try {
    initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.backups });
  } catch (error) {
    caught = error;
  }
  db.close();
  if ((caught as { code?: string } | undefined)?.code !== "DATABASE_MIGRATION_FAILED") {
    throw new Error("The upgrade did not stop as injected.", { cause: caught });
  }
  return { during: written[0]!, after: upgradeBackups(old) };
}

function restore(old: Old, source: string, damage?: (db: DatabaseSync) => void) {
  const target = join(old.root, "restored.sqlite");
  new WorkIntelligenceStore(target, { backup: { directory: join(old.root, "target-backups") } }).close();
  return restoreDatabase({
    source,
    databasePath: target,
    upgradeAllowedAt: databaseName(target),
    initializeStaging: (db) => {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      damage?.(db);
    },
    backup: { directory: join(old.root, "target-backups") },
  });
}

/** The outcome as a value, so a refusal reads as a failed assertion. */
function restoreOutcome(...args: Parameters<typeof restore>): string {
  try {
    restore(...args);
    return "restored";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

/** One stored event of a Session that is not there. */
const orphan = (db: DatabaseSync) => {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("UPDATE work_events SET session_id = 'ghost' WHERE rowid = (SELECT MIN(rowid) FROM work_events)");
};

const violations = (db: DatabaseSync) => db.prepare("PRAGMA foreign_key_check").all().length;

describe("#665 a database with a foreign key violation can be restored from its backups", () => {
  function damaged() {
    const old = oldDatabase();
    const db = new DatabaseSync(old.databasePath);
    orphan(db);
    if (violations(db) !== 1) throw new Error(`Expected one violation, found ${violations(db)}.`);
    const backup = join(old.root, "before.sqlite");
    db.prepare("VACUUM INTO ?").run(backup);
    db.close();
    return { old, backup };
  }

  it("restores the same backup without the violation", () => {
    const old = oldDatabase();
    const backup = join(old.root, "before.sqlite");
    const db = new DatabaseSync(old.databasePath);
    db.prepare("VACUUM INTO ?").run(backup);
    db.close();
    expect(restoreOutcome(old, backup)).toBe("restored");
  });

  it("still refuses a violation the restore itself added", () => {
    const old = oldDatabase();
    const backup = join(old.root, "before.sqlite");
    const db = new DatabaseSync(old.databasePath);
    db.prepare("VACUUM INTO ?").run(backup);
    db.close();
    expect(restoreOutcome(old, backup, (staged) => orphan(staged))).toBe("RESTORE_VERIFY_FAILED");
  });

  stillOpen("restores a backup made before the upgrade", () => {
    const { old, backup } = damaged();
    expect(restoreOutcome(old, backup)).toBe("restored");
  });

  stillOpen("restores a backup made after the upgrade", () => {
    const { old } = damaged();
    const store = new WorkIntelligenceStore(old.databasePath, { backup: { directory: old.backups } });
    const db = (store as unknown as { db: DatabaseSync }).db;
    if (violations(db) !== 1) throw new Error("The upgrade changed the violation.");
    const { created } = backupDatabase(db, old.databasePath, { directory: old.backups });
    store.close();
    expect(restoreOutcome(old, join(old.backups, created.fileName))).toBe("restored");
  });
});

describe("#666 opening an old database from the MCP answers that it needs an upgrade", () => {
  stillOpen("does not upgrade the file or write a backup", () => {
    const old = oldDatabase();
    const before = schemaOf(old.databasePath);
    const access = new McpStoreAccess(
      () => new WorkIntelligenceStore(old.databasePath, { backup: { directory: old.backups } }),
    );
    const answered = access.startupFailure?.code ?? "opened";
    access.close();
    if (before === LATEST_SCHEMA_VERSION) throw new Error("The file was not old.");
    expect({ answered, schema: schemaOf(old.databasePath), backups: upgradeBackups(old).length }).toEqual({
      answered: "DATABASE_NEEDS_UPGRADE",
      schema: before,
      backups: 0,
    });
  });
});

describe("#667 upgrade backups do not add up or push out a person's own", () => {
  it("keeps a person's backups through three upgrades that stopped", () => {
    const old = oldDatabase();
    const db = new DatabaseSync(old.databasePath);
    const own = [1, 2, 3].map(
      (minute) =>
        backupDatabase(db, old.databasePath, { directory: old.backups, now: new Date(Date.UTC(2026, 0, 1, 0, minute)) })
          .created.fileName,
    );
    db.close();
    const before = own.map((name) => sha256(join(old.backups, name)));
    for (let attempt = 0; attempt < 3; attempt += 1) failedUpgrade(old, "unconfirmed");
    expect(own.map((name) => sha256(join(old.backups, name)))).toEqual(before);
  });

  stillOpen("leaves one upgrade backup after three upgrades of the same file that stopped", () => {
    const old = oldDatabase();
    for (let attempt = 0; attempt < 3; attempt += 1) failedUpgrade(old, "unconfirmed");
    expect(upgradeBackups(old)).toHaveLength(1);
  });
});

describe("#676 a retried upgrade reuses the backup of the same file", () => {
  /** Older upgrades' backups, of two other schema versions. */
  function withOlder() {
    const old = oldDatabase();
    mkdirSync(old.backups);
    const older = ["v40-20250101T000000Z", "v44-20250601T000000Z"].map((stamp) => `live-pre-migration-${stamp}.sqlite`);
    const db = new DatabaseSync(old.databasePath);
    for (const name of older) db.prepare("VACUUM INTO ?").run(join(old.backups, name));
    db.close();
    return { old, older };
  }

  it("keeps every older backup at the first stop", () => {
    const { old, older } = withOlder();
    expect(failedUpgrade(old, "unconfirmed").after).toEqual(expect.arrayContaining(older));
  });

  stillOpen("writes no second backup, and removes none, when the file has not changed", () => {
    const { old } = withOlder();
    const first = failedUpgrade(old, "unconfirmed").after;
    if (first.length !== 3) throw new Error(`Expected 3 backups, found ${first.length}.`);
    expect(failedUpgrade(old, "unconfirmed").after).toEqual(first);
  });

  stillOpen("keeps the backup of a stop that left the file unchanged, for the next start", () => {
    const old = oldDatabase();
    const { during, after } = failedUpgrade(old, "unchanged");
    if (during.length !== 1) throw new Error(`Expected 1 backup while upgrading, found ${during.length}.`);
    expect(after).toEqual(during);
  });
});
