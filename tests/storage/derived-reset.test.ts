import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { clearDerived, DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { isProjectionCurrent } from "../../packages/storage/src/projector/projector.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { DATABASE_COMMANDS } from "../helpers/lifecycle-entries.js";
import { addToyTables, catchUp, TITLES, toyRebuilt, toyTables } from "../helpers/projector-product-toy.js";
import { searchTruth } from "../helpers/search-truth.js";
import { all, run } from "../helpers/projector-toy.js";
import { indexedChunks } from "../helpers/indexed-chunks.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Fixture {
  readonly path: string;
  readonly directory: string;
  readonly backups: string;
}

const TOKEN = `ghp_${"D".repeat(36)}`;

/** A database with two finalized Sessions and the toy projection caught up, closed. */
function fixture(): Fixture {
  const directory = makeTemporaryDirectory("work-intelligence-derived-");
  directories.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(path);
  const project = store.addProject("Derived", root);
  store.updateProject(project.id, { status: "tracked" });
  for (const key of ["one", "two"]) {
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Synthetic ${key}`,
      summary: `Synthetic summary ${key}.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      handoffContent: `Synthetic handoff ${key}.`,
      changedFiles: ["src/fixture.ts"],
      verification: { status: "passed" },
      events: [{ type: "execution", summary: `Synthetic event ${key}.` }],
    });
  }
  store.close();
  const made = { path, directory, backups: join(directory, "backups") };
  inside(made, (db) => {
    addToyTables(db);
    catchUp(db);
    expect(isProjectionCurrent(db, TITLES)).toBe(true);
  });
  return made;
}

function inside<T>({ path }: Fixture, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

const open = (made: Fixture): void => {
  const store = new WorkIntelligenceStore(made.path, { backup: { directory: made.backups } });
  store.close();
};

/** Each lifecycle entry: what it is run on, and whether it must forget everything derived. */
const ENTRIES: ReadonlyArray<{
  readonly name: string;
  readonly command?: string;
  readonly forgets: boolean;
  run(made: Fixture): void;
}> = [
  {
    name: "restore",
    command: "restore",
    forgets: true,
    run(made) {
      const source = inside(made, (db) => backupDatabase(db, made.path, { directory: made.backups })).created;
      restoreDatabase({
        source: join(made.backups, source.fileName),
        databasePath: made.path,
        upgradeAllowedAt: databaseName(made.path),
        initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
      });
    },
  },
  {
    name: "db:redact --apply",
    command: "redact",
    forgets: true,
    run(made) {
      inside(made, (db) => run(db, "UPDATE sessions SET title = ? WHERE title = 'Synthetic one'", `key ${TOKEN}`));
      inside(made, catchUp);
      redactDatabase({ databasePath: made.path, apply: true, backup: { directory: made.backups } });
      inside(made, (db) => expect(JSON.stringify(all(db, "SELECT title FROM sessions"))).not.toContain(TOKEN));
    },
  },
  {
    name: "db:maintain",
    command: "maintain",
    forgets: false,
    run(made) {
      maintainDatabase({ databasePath: made.path, backup: { directory: made.backups } });
    },
  },
  {
    name: "db:repair-instants with a reading",
    command: "repair-instants",
    forgets: true,
    run(made) {
      inside(made, (db) =>
        db.exec("DROP TRIGGER trg_instant_sessions_update; UPDATE sessions SET completed_at = 'yesterday'"),
      );
      inside(made, catchUp);
      const result = repairStoredTimes({
        databasePath: made.path,
        readings: [{ read: "yesterday", as: "2026-01-02T03:04:05Z" }],
        backup: { directory: made.backups },
      });
      expect(result).toMatchObject({ upgraded: true });
    },
  },
  {
    name: "open, value to respell",
    forgets: true,
    run(made) {
      inside(made, (db) =>
        db.exec(
          "DROP TRIGGER trg_instant_sessions_update; UPDATE sessions SET completed_at = '2026-01-01T08:00:00+08:00'",
        ),
      );
      inside(made, catchUp);
      open(made);
    },
  },
  {
    name: "open, nothing to respell",
    forgets: false,
    run(made) {
      inside(made, (db) => db.exec("DROP TRIGGER trg_instant_sessions_update"));
      open(made);
    },
  },
];

describe("lifecycle entries and what is derived", () => {
  it.each(ENTRIES)("$name: no state row, or the projection is a rebuild from the facts", ({ run: enter, forgets }) => {
    const made = fixture();
    enter(made);
    inside(made, (db) => {
      // db:maintain also rebuilds the search projection, whose rows are then those of the facts.
      const states = all(db, "SELECT * FROM projection_state WHERE name <> 'search'");
      if (all(db, "SELECT * FROM projection_state WHERE name = 'search'").length > 0) {
        expect(indexedChunks(db)).toEqual(searchTruth(db).chunks);
      }
      if (states.length > 0) expect(toyTables(db)).toEqual(toyRebuilt(db));
      expect(states).toHaveLength(forgets ? 0 : 1);
      if (forgets) expect(all(db, "SELECT * FROM record_changes")).toEqual([]);
      catchUp(db);
      expect(toyTables(db)).toEqual(toyRebuilt(db));
    });
  });

  it("has a row for every command of the CLI that can change facts without the triggers", () => {
    const covered = new Set(ENTRIES.flatMap((entry) => entry.command ?? []));
    const lifecycle = Object.entries(DATABASE_COMMANDS).flatMap(([name, kind]) => (kind === "lifecycle" ? [name] : []));
    expect([...covered].sort()).toEqual(lifecycle.sort());
  });

  it("knows every migration after the change queue's: one that changes facts without triggers clears, with a row", () => {
    // 77, 79, 80 and 84 make empty derived tables and change no fact; 78 adds one, and a column of a derived table; 81
    // rewrites stored reminder choices with the triggers on; 82 and 83 only change indexes; 85 numbers the Knowledge
    // pages (`walk_seq`, which no derived row holds before it) and makes empty derived tables; 86
    // numbers the reminder choices and fills a table its own triggers keep, neither of which a derived row reads;
    // 87 only adds indexes; 88 adds a column to `change_revisions` and changes no fact; 89 deletes the second link of a
    // pair with the triggers on, and without them only dates links (`changed_at`), which no derived row reads;
    // 90 changes the text of three CHECKs; 91 makes empty tables, fills one from the deletion audits, and adds triggers that write only to them;
    // 92 only adds indexes; 93 changes the keys of imported Sessions without the triggers, which no derived row reads; 94
    // moves each update request from its page to a row before the new table has triggers, and the page's derived state
    // reads the same time from it; 95 adds a column and changes no fact; 96 counts every row once (`vv`), which no
    // derived row reads; 97 adds a column to the decisions, which no derived row reads either;
    // 98 only makes triggers again; 99 adds a column to the cleanup verdicts, which no derived row reads.
    expect(SCHEMA_MIGRATION_VERSIONS.filter((version) => version > 76)).toEqual([
      77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99,
    ]);
  });

  it("lists every place that drops a trigger or takes the maintenance lock", () => {
    // What each one does to derived data. A new place, or one more in a file, needs a line here and a row above.
    const PLACES: Record<string, number> = {
      "database-initialization.ts": 1, // acquireMaintenanceLock itself
      "database-maintenance.ts": 3, // db:maintain (VACUUM and search) and repair-instants (the open's upgrade)
      "database-redaction.ts": 3, // db:redact --apply, which clears
      "schema-migrations.ts": 28, // up to 76, the search triggers of 77, the related-work ones of 79 (both only derived), the page ones 94 makes again and the respelling
      "stored-times.ts": 1, // TEMP triggers of the respelling
      // Rolled back with its savepoint (`stored-time-hashes.ts`), or put back after migration 81 wrote local columns
      // alone: no fact changes.
      "table-triggers.ts": 1,
    };
    const root = resolve(import.meta.dirname, "../../packages/storage/src");
    const found = Object.fromEntries(
      (readdirSync(root, { recursive: true }) as string[])
        .filter((name) => name.endsWith(".ts"))
        .map((name) => {
          const text = readFileSync(join(root, name), "utf8");
          return [name, text.split("\n").filter((line) => /DROP TRIGGER|acquireMaintenanceLock/.test(line)).length];
        })
        .filter(([, count]) => count !== 0),
    );
    expect(found).toEqual(PLACES);
  });
});

describe("clearDerived", () => {
  it("empties every derived table that exists and skips those an older schema lacks", () => {
    const made = fixture();
    inside(made, (db) => {
      run(db, "INSERT INTO projection_walks VALUES ('toy_titles', '', '', NULL)");
      run(db, "INSERT INTO projection_skips VALUES ('toy_titles', 'session', 'x', 'oversized', NULL)");
      clearDerived(db);
      for (const table of DERIVED_TABLES) expect(all(db, `SELECT * FROM ${table}`)).toEqual([]);
    });
    const old = new DatabaseSync(":memory:");
    expect(() => clearDerived(old)).not.toThrow();
    old.close();
  });

  it("holds the tables of every projection of this build", () => {
    const tables = PROJECTIONS.flatMap((projection) => [...projection.tables, ...projection.aggregates]);
    expect(tables.filter((table) => !(DERIVED_TABLES as readonly string[]).includes(table))).toEqual([]);
  });
});

describe("a restore and a process that still holds the database", () => {
  it("db:redact forgets in the transaction that masks: when it cannot, nothing is masked", () => {
    const made = fixture();
    inside(made, (db) => {
      run(db, "UPDATE sessions SET title = ? WHERE title = 'Synthetic one'", `key ${TOKEN}`);
      db.exec("CREATE TRIGGER planted BEFORE DELETE ON projection_state BEGIN SELECT RAISE(ABORT, 'planted'); END");
    });
    const redact = () => redactDatabase({ databasePath: made.path, apply: true, backup: { directory: made.backups } });
    expect(redact).toThrow("變更已回復");
    inside(made, (db) => expect(JSON.stringify(all(db, "SELECT title FROM sessions"))).toContain(TOKEN));
  });

  it("is refused while a store runs its sweep", () => {
    const made = fixture();
    const source = inside(made, (db) => backupDatabase(db, made.path, { directory: made.backups })).created;
    const store = new WorkIntelligenceStore(made.path, { backup: { directory: made.backups } });
    stores.push(store);
    store.startProjectionSweep();
    expect(() =>
      restoreDatabase({
        source: join(made.backups, source.fileName),
        databasePath: made.path,
        upgradeAllowedAt: databaseName(made.path),
        initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
      }),
    ).toThrow(expect.objectContaining({ code: "RESTORE_DATABASE_IN_USE" }));
  });
});
