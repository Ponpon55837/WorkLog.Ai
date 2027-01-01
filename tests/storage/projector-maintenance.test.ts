import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inspectProjections,
  readProjectionStatus,
  rebuildProjections,
} from "../../packages/storage/src/projector/maintenance.js";
import {
  isProjectionCurrent,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import {
  addGroup,
  addItem,
  addRef,
  all,
  F,
  openToy,
  rebuilt,
  revisionOf,
  run,
  S,
  seed,
  stored,
} from "../helpers/projector-toy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];
const connections: DatabaseSync[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function file(): { path: string; db: DatabaseSync } {
  const directory = makeTemporaryDirectory("work-intelligence-projections-");
  directories.push(directory);
  const path = join(directory, "toy.sqlite");
  const db = openToy(path);
  connections.push(db);
  return { path, db };
}

const settle = (db: DatabaseSync, projection: ProjectionDefinition) => {
  for (let i = 0; i < 100 && !isProjectionCurrent(db, projection); i += 1) {
    runProjectionSlice(db, projection, "changes", { maxEntities: 100 });
    runProjectionSlice(db, projection, "walk", { maxEntities: 100 });
  }
};

describe("projection status", () => {
  it("status: no projection and no state row is no report", () => {
    const { path } = file();
    expect(inspectProjections(path, [])).toEqual([]);
  });

  it("status: only what the stored state proves, one entry per projection and per stored row", () => {
    const { path, db } = file();
    addItem(db, "a");
    expect(inspectProjections(path, [F])).toEqual([
      { name: "f", codeVersion: 1, groupWalks: 0, skipped: 0, holdsReclaim: false },
    ]);
    seed(db, F);
    seed(db, { ...S, version: 3 });
    run(db, "INSERT INTO projection_state (name, version, last_revision) VALUES ('gone', 1, 0)");
    run(db, "INSERT INTO projection_walks VALUES ('f', '', '', 'a'), ('f', 'toy_group_label', 'g', NULL)");
    run(db, "INSERT INTO projection_skips VALUES ('f', 'toy_item', 'a', 'oversized', NULL)");
    addItem(db, "b");
    expect(inspectProjections(path, [F, S])).toEqual([
      {
        name: "f",
        codeVersion: 1,
        state: { version: 1, revisionGap: 1 },
        current: false,
        pendingRevision: revisionOf(db),
        build: { position: "a" },
        groupWalks: 1,
        skipped: 1,
        holdsReclaim: false,
      },
      {
        name: "s",
        codeVersion: 1,
        state: { version: 3, revisionGap: 1 },
        groupWalks: 0,
        skipped: 0,
        holdsReclaim: false,
      },
      {
        name: "gone",
        state: { version: 1, revisionGap: revisionOf(db) },
        groupWalks: 0,
        skipped: 0,
        holdsReclaim: true,
      },
    ]);
  });

  it("status: one entity written many times is a distance in revisions, over one pending row", () => {
    const { db } = file();
    seed(db, F);
    addItem(db, "a");
    for (let i = 0; i < 200; i += 1) run(db, "UPDATE toy_items SET note = note || '.' WHERE id = 'a'");
    expect(readProjectionStatus(db, [F])[0]!.state!.revisionGap).toBeGreaterThan(200);
    expect(all(db, "SELECT * FROM record_changes")).toHaveLength(1);
  });

  it("status: a writer and a slice that commit between its statements do not show in one report", () => {
    const { db, path } = file();
    seed(db, F);
    const other = new DatabaseSync(path);
    connections.push(other);
    let n = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      // Between two statements of the report: a write, and every other time the slice that applies it.
      addItem(other, `i${n}`);
      if ((n += 1) % 2 === 0) runProjectionSlice(other, F, "changes", { maxEntities: 100 });
      return prepare(sql);
    };
    const [status] = readProjectionStatus(db, [F]);
    db.prepare = prepare;
    expect(n).toBeGreaterThan(5);
    expect(status!.state!.revisionGap).toBeGreaterThanOrEqual(0);
    expect(status!.current).toBe(status!.pendingRevision === undefined);
  });
});

describe("projection rebuild", () => {
  function built(): { path: string; db: DatabaseSync } {
    const made = file();
    addGroup(made.db, "g", "one");
    for (const id of ["a", "b", "c"]) addItem(made.db, id, "g");
    addRef(made.db, "x", "a", "b", 2);
    settle(made.db, F);
    settle(made.db, S);
    // Rows no queue row will ever correct.
    run(made.db, "UPDATE toy_cites SET weight = 99");
    run(made.db, "UPDATE toy_cited SET total = 99");
    run(made.db, "DELETE FROM toy_labels WHERE item = 'a'");
    return made;
  }

  it("rebuild: the named projection is rebuilt from the facts, and only it", () => {
    const { path, db } = built();
    expect(rebuildProjections({ databasePath: path, projections: [F, S], name: "f" })).toEqual([
      { name: "f", rebuilt: true },
    ]);
    expect(stored(db)).toMatchObject({ cites: rebuilt(db).cites, cited: rebuilt(db).cited });
    expect(stored(db).labels).toHaveLength(2);
    expect(isProjectionCurrent(db, F)).toBe(true);
  });

  it("rebuild: every projection given when none is named", () => {
    const { path, db } = built();
    rebuildProjections({ databasePath: path, projections: [F, S] });
    expect(stored(db)).toEqual(rebuilt(db));
    expect(isProjectionCurrent(db, F) && isProjectionCurrent(db, S)).toBe(true);
  });

  it("rebuild: a projection a newer build stored is left as it is", () => {
    const { path, db } = built();
    run(db, "UPDATE projection_state SET version = 2 WHERE name = 'f'");
    const before = stored(db);
    expect(rebuildProjections({ databasePath: path, projections: [F] })).toEqual([{ name: "f", rebuilt: false }]);
    expect(stored(db)).toEqual(before);
  });

  it("rebuild: an unknown name and a database of another schema are refused, and nothing is written", () => {
    const { path, db } = built();
    const before = stored(db);
    expect(() => rebuildProjections({ databasePath: path, projections: [F], name: "nope" })).toThrow("可用的有：f");
    run(db, "INSERT INTO schema_migrations (version, name, applied_at) VALUES (999999, 'newer', 'now')");
    expect(() => rebuildProjections({ databasePath: path, projections: [F] })).toThrow();
    expect(stored(db)).toEqual(before);
  });

  it("rebuild: the reset waits for another writer as the slices do", () => {
    const { path, db } = built();
    const holder = new DatabaseSync(path);
    connections.push(holder);
    holder.exec("BEGIN IMMEDIATE");
    const waits: number[] = [];
    const wait = vi.spyOn(Atomics, "wait").mockImplementation((_array, _index, _value, ms) => {
      if (waits.push(ms!) === 1) holder.exec("ROLLBACK");
      return "timed-out";
    });
    try {
      expect(rebuildProjections({ databasePath: path, projections: [F] })).toEqual([{ name: "f", rebuilt: true }]);
    } finally {
      wait.mockRestore();
    }
    // The busy pause, then after each slice at least the sweep's gap, so another writer finds the lock free.
    expect(waits[0]).toBe(50);
    expect(waits.length).toBeGreaterThan(1);
    expect(Math.min(...waits.slice(1))).toBeGreaterThanOrEqual(20);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
  });

  it("rebuild: ends after one walk of the records, however often others write meanwhile", () => {
    const { path, db } = built();
    let writes = 0;
    const wait = vi.spyOn(Atomics, "wait").mockImplementation(() => {
      if ((writes += 1) > 50) throw new Error("The rebuild follows the writer instead of ending.");
      addItem(db, `late-${writes}`, "g");
      addRef(db, `x-late-${writes}`, `late-${writes}`, "b", 3);
      return "timed-out";
    });
    try {
      expect(rebuildProjections({ databasePath: path, projections: [F] })).toEqual([{ name: "f", rebuilt: true }]);
    } finally {
      wait.mockRestore();
    }
    expect(writes).toBeGreaterThan(0);
    // What was written meanwhile is queued, not lost: applying the queue gives what a rebuild from the facts gives.
    settle(db, F);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
    expect(stored(db).cited).toEqual(rebuilt(db).cited);
  });

  it("rebuild: a database older than this build is told to upgrade, not to restart", () => {
    const { path, db } = built();
    run(db, "DELETE FROM schema_migrations WHERE version = (SELECT MAX(version) FROM schema_migrations)");
    expect(() => rebuildProjections({ databasePath: path, projections: [F] })).toThrow("需要先更新");
  });

  it("rebuild: with no projection nothing is opened", () => {
    expect(rebuildProjections({ databasePath: "/nowhere/none.sqlite", projections: [] })).toEqual([]);
  });
});
