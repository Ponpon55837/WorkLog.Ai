import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  addsNoViolation,
  countViolations,
  foreignKeyViolations,
} from "../../packages/storage/src/foreign-key-violations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { INTERRUPTED_UPGRADE_FROM } from "../helpers/schema-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The schema 1.7.9 wrote, which the report was made on: a real file of it. */
const REPORTED_SCHEMA = 45;

function oldDatabase(schema = INTERRUPTED_UPGRADE_FROM) {
  const root = makeTemporaryDirectory("restore-violations-");
  directories.push(root);
  const databasePath = join(root, "live.sqlite");
  if (schema === REPORTED_SCHEMA)
    copyFileSync(join(import.meta.dirname, `../fixtures/upgrade/schema-${schema}.sqlite`), databasePath);
  else createOldSchemaDatabase(databasePath, join(root, "orchard"), schema);
  return { root, databasePath, backups: join(root, "backups") };
}

type Old = ReturnType<typeof oldDatabase>;

/** One stored event of a Session that is not there. */
function orphan(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("UPDATE work_events SET session_id = 'ghost' WHERE rowid = (SELECT MIN(rowid) FROM work_events)");
}

function copyOf(old: Old, change?: (db: DatabaseSync) => void): string {
  const db = new DatabaseSync(old.databasePath);
  change?.(db);
  const backup = join(old.root, "before.sqlite");
  db.prepare("VACUUM INTO ?").run(backup);
  db.close();
  return backup;
}

function restore(old: Old, source: string, change?: (db: DatabaseSync) => void) {
  const target = join(old.root, "restored.sqlite");
  const backup = { directory: join(old.root, "target-backups") };
  new WorkIntelligenceStore(target, { backup }).close();
  return restoreDatabase({
    source,
    databasePath: target,
    upgradeAllowedAt: databaseName(target),
    initializeStaging: (db) => {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      change?.(db);
    },
    backup,
  });
}

const refused = expect.objectContaining({ code: "RESTORE_VERIFY_FAILED" });

describe.each([INTERRUPTED_UPGRADE_FROM, REPORTED_SCHEMA])(
  "a backup of schema %i that already breaks a foreign key can be restored (#665)",
  (schema) => {
    it("restores a backup made before the upgrade and says how many rows break one", () => {
      const old = oldDatabase(schema);
      expect(restore(old, copyOf(old, orphan)).foreignKeyViolations).toBe(1);
    });

    it("restores a backup made after the upgrade", () => {
      const old = oldDatabase(schema);
      copyOf(old, orphan);
      const store = new WorkIntelligenceStore(old.databasePath, { backup: { directory: old.backups } });
      const db = (store as unknown as { db: DatabaseSync }).db;
      const { created } = backupDatabase(db, old.databasePath, { directory: old.backups });
      store.close();
      expect(restore(old, join(old.backups, created.fileName)).foreignKeyViolations).toBe(1);
    });

    it("reports none for a whole backup", () => {
      const old = oldDatabase(schema);
      expect(restore(old, copyOf(old)).foreignKeyViolations).toBe(0);
    });

    it("still refuses a violation the restore itself added", () => {
      const old = oldDatabase(schema);
      const backup = copyOf(old);
      expect(() => restore(old, backup, orphan)).toThrow(refused);
    });

    it("refuses when one violation is gone and another is new", () => {
      const old = oldDatabase(schema);
      const backup = copyOf(old, orphan);
      expect(() =>
        restore(old, backup, (db) => {
          db.exec("PRAGMA foreign_keys = OFF");
          db.exec("UPDATE work_events SET session_id = 'other ghost' WHERE session_id = 'ghost'");
        }),
      ).toThrow(refused);
    });
  },
);

describe("violations are named by what they say, not by where they are (#665)", () => {
  const violationsOf = (sql: string) => {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    try {
      db.exec(
        `CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (id TEXT PRIMARY KEY, p TEXT REFERENCES p(id)); ${sql}`,
      );
      return foreignKeyViolations(db);
    } finally {
      db.close();
    }
  };
  const before = violationsOf("INSERT INTO c VALUES ('a', 'x'), ('b', 'y')");

  it.each([
    ["the same rows in another order", "INSERT INTO c VALUES ('b', 'y'), ('a', 'x')", true],
    ["one repaired", "INSERT INTO c VALUES ('b', 'y')", true],
    ["two exchanged", "INSERT INTO c VALUES ('a', 'y'), ('b', 'x')", false],
    ["one gone and one new", "INSERT INTO c VALUES ('a', 'x'), ('d', 'y')", false],
    ["one more", "INSERT INTO c VALUES ('a', 'x'), ('b', 'y'), ('d', 'z')", false],
  ])("%s", (_name, sql, accepted) => {
    expect(addsNoViolation(before, violationsOf(sql))).toBe(accepted);
  });

  it("keeps the names when a table is rebuilt, which renumbers its rows", () => {
    const rows = "INSERT INTO c VALUES ('a', 'x'), ('b', 'y')";
    const rebuilt = violationsOf(
      `${rows}; CREATE TABLE c2 (id TEXT PRIMARY KEY, p TEXT REFERENCES p(id));
       INSERT INTO c2 SELECT * FROM c ORDER BY id DESC; DROP TABLE c; ALTER TABLE c2 RENAME TO c`,
    );
    expect([...rebuilt]).toEqual(expect.arrayContaining([...before]));
    expect(rebuilt.size).toBe(before.size);
  });

  // Rows without a primary key that hold the same value have one name between them, so they are counted.
  it("counts each of the rows that share a name, and refuses one more of them", () => {
    const keyless = "CREATE TABLE k (p TEXT REFERENCES p(id));";
    const two = violationsOf(`${keyless} INSERT INTO k VALUES ('x'), ('x')`);
    const three = violationsOf(`${keyless} INSERT INTO k VALUES ('x'), ('x'), ('x')`);
    expect(two.size).toBe(1);
    expect(countViolations(two)).toBe(2);
    expect(addsNoViolation(two, two)).toBe(true);
    expect(addsNoViolation(three, two)).toBe(true);
    expect(addsNoViolation(two, three)).toBe(false);
  });

  it("refuses to go on when a violation SQLite reports cannot be named", () => {
    // The check compares 1 as the parent's text, '1'; a query compares '01' as the child's number, and finds a parent.
    expect(() =>
      violationsOf(
        "CREATE TABLE n (p INTEGER REFERENCES p(id)); INSERT INTO p VALUES ('01'); INSERT INTO n VALUES (1)",
      ),
    ).toThrow("n has 1 violations of p and 0 were named.");
  });

  it("keeps the names when the columns of a composite key are listed in another order", () => {
    const listed = (columns: string) =>
      violationsOf(`CREATE TABLE q (a TEXT, b TEXT, UNIQUE (a, b), UNIQUE (b, a));
        CREATE TABLE d (id TEXT PRIMARY KEY, a TEXT, b TEXT, FOREIGN KEY (${columns}) REFERENCES q(${columns}));
        INSERT INTO d VALUES ('r', 'x', 'y')`);
    expect(countViolations(listed("a, b"))).toBe(1);
    expect(listed("b, a")).toEqual(listed("a, b"));
  });

  it("names the rows that refer to a table that is not there", () => {
    const missing = (value: string) =>
      violationsOf(`CREATE TABLE m (id TEXT PRIMARY KEY, g TEXT REFERENCES gone(id));
        INSERT INTO m VALUES ('r', '${value}'), ('s', NULL)`);
    expect(countViolations(missing("x"))).toBe(1);
    expect(addsNoViolation(missing("x"), missing("x"))).toBe(true);
    expect(addsNoViolation(missing("x"), missing("y"))).toBe(false);
  });
});
