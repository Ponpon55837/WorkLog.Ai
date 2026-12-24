import { type DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  isProjectionCurrent,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { observeReads } from "../helpers/observe-reads.js";
import {
  addGroup,
  addItem,
  addLink,
  addRef,
  all,
  checkpointOf,
  F,
  linked,
  openToy,
  OTHERS,
  P,
  queue,
  rebuilt,
  relinked,
  revisionOf,
  run,
  S,
  seed,
  stored,
} from "../helpers/projector-toy.js";

const open: DatabaseSync[] = [];
function toy(...projections: ProjectionDefinition[]): DatabaseSync {
  const db = openToy();
  open.push(db);
  for (const projection of projections) seed(db, projection);
  return db;
}
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function slice(db: DatabaseSync, projection: ProjectionDefinition, work: "changes" | "walk" = "changes", max = 100) {
  const result = runProjectionSlice(db, projection, work, { maxEntities: max });
  if (result.busy) throw new Error("busy");
  return result.units;
}

/** Runs changes and walk slices until the projection is current. */
function settle(db: DatabaseSync, projection: ProjectionDefinition, max = 100): void {
  for (let i = 0; i < 1000 && !isProjectionCurrent(db, projection); i += 1) {
    slice(db, projection, "changes", max);
    if (projection.expand) slice(db, projection, "walk", max);
  }
  expect(isProjectionCurrent(db, projection), `${projection.name} is current`).toBe(true);
}

/** The writes to the projections' tables, counted by the database. */
function countWrites(db: DatabaseSync, tables = ["toy_cites", "toy_cited", "toy_labels"]): () => number {
  db.exec("CREATE TEMP TABLE writes (n INTEGER)");
  for (const table of tables) {
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
      db.exec(`CREATE TEMP TRIGGER w_${table}_${operation} AFTER ${operation} ON ${table}
               BEGIN INSERT INTO writes VALUES (1); END`);
    }
  }
  return () => (db.prepare("SELECT COUNT(*) AS n FROM writes").get() as { n: number }).n;
}

/** `failOn` makes the rule throw for one owner. */
function failing(projection: ProjectionDefinition, failOn: string): ProjectionDefinition {
  return {
    ...projection,
    derive: (db, owner) => {
      if (owner.id === failOn) throw new Error("planted failure");
      return projection.derive(db, owner);
    },
  };
}

const revisionsOf = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT revision FROM record_changes WHERE entity_id = ?").get(id) as { revision: number } | undefined)
    ?.revision;

/** What the reset and the build of the next commit do, stood in for by the test: see the R cases. */
const registry = {
  drop(db: DatabaseSync, projection: ProjectionDefinition): void {
    runImmediateTransaction(db, () => {
      run(db, "DELETE FROM projection_state WHERE name = ?", projection.name);
      run(db, "DELETE FROM projection_walks WHERE name = ?", projection.name);
      for (const table of projection.tables) run(db, `DELETE FROM ${table}`);
    });
  },
  startBuild(db: DatabaseSync, name: string, version = 1): void {
    runImmediateTransaction(db, () => {
      run(
        db,
        `INSERT INTO projection_state (name, version, last_revision)
         VALUES (?, ?, (SELECT data_revision FROM change_revisions))`,
        name,
        version,
      );
    });
  },
  enumerateLabels(db: DatabaseSync): void {
    run(db, "DELETE FROM toy_labels");
    run(db, "INSERT INTO toy_labels SELECT i.id, g.label FROM toy_items i JOIN toy_groups g ON g.id = i.group_id");
  },
};

const labelRowsOf = (db: DatabaseSync, id: string) => all(db, "SELECT * FROM toy_labels WHERE item = ?", id);

describe("the one rule", () => {
  it("compaction: P to Q to R with Q deleted, and a delete then re-create, equal a rebuild", () => {
    const db = toy(F);
    for (const id of ["p", "q", "r"]) addItem(db, id);
    addRef(db, "x", "p", "q", 2);
    settle(db, F);
    run(db, "UPDATE toy_refs SET dst = 'r' WHERE id = 'x'");
    run(db, "DELETE FROM toy_items WHERE id = 'q'");
    settle(db, F);
    expect(stored(db).cites).toEqual([{ src: "p", dst: "r", weight: 2 }]);
    expect(stored(db).cited).toEqual([{ dst: "r", refs: 1, total: 2 }]);
    expect(stored(db)).toMatchObject({ cites: rebuilt(db).cites, cited: rebuilt(db).cited });
    // The same id deleted and created again before the projector runs: the queue keeps one upsert row.
    run(db, "DELETE FROM toy_items WHERE id = 'p'");
    addItem(db, "p");
    addRef(db, "y", "p", "s");
    settle(db, F);
    expect(stored(db)).toMatchObject({ cites: rebuilt(db).cites, cited: rebuilt(db).cited });
    expect(stored(db).cites).toEqual([{ src: "p", dst: "s", weight: 1 }]);
  });

  it("Z1: a change of an unread column writes no projection row, moves the checkpoint and is current", () => {
    const db = toy(F);
    addItem(db, "p");
    addRef(db, "x", "p", "q");
    settle(db, F);
    const writes = countWrites(db);
    run(db, "UPDATE toy_items SET note = 'changed' WHERE id = 'p'");
    expect(isProjectionCurrent(db, F)).toBe(false);
    expect(slice(db, F)).toBe(1);
    expect(writes()).toBe(0);
    expect(checkpointOf(db, F)).toBe(revisionsOf(db, "p"));
    expect(isProjectionCurrent(db, F)).toBe(true);
  });

  it("Z3: a changed value under the same key moves the counter", () => {
    const db = toy(F);
    addItem(db, "p");
    addRef(db, "x", "p", "q", 2);
    settle(db, F);
    run(db, "UPDATE toy_refs SET weight = 7 WHERE id = 'x'");
    settle(db, F);
    expect(stored(db).cites).toEqual([{ src: "p", dst: "q", weight: 7 }]);
    expect(stored(db).cited).toEqual([{ dst: "q", refs: 1, total: 7 }]);
  });
});

describe("owner columns", () => {
  /** Items p and q, and an "other" that has the id of the item p: two owners whose ids are equal. */
  function linkedUp(): DatabaseSync {
    const db = toy(P);
    addLink(db, "d", "p", "o", 2);
    addLink(db, "c", "p", "o", 2);
    addLink(db, "x", "q", "p", 1);
    settle(db, P);
    expect(linked(db)).toEqual(relinked(db));
    return db;
  }

  it("typed owners: two types that share an id each keep their rows", () => {
    const db = linkedUp();
    expect(linked(db).ends.map((row) => `${row.node}-${row.peer}`)).toEqual(["p-o", "p-o", "q-p"]);
    run(db, "UPDATE toy_links SET label = 'new' WHERE id = 'c'");
    settle(db, P, 1);
    expect(linked(db)).toEqual(relinked(db));
  });

  it("typed owners: an owner's rows are found by the primary key and an index, never by a scan", () => {
    const db = linkedUp();
    run(db, "UPDATE toy_links SET weight = 3 WHERE id = 'x'");
    const { reads } = observeReads(db, () => slice(db, P));
    const found = reads.filter((read) => /^SELECT .* FROM toy_(ends|tallies) WHERE/s.test(read.sql));
    expect(found.length).toBeGreaterThan(0);
    for (const read of found) expect(read.plan).not.toContain("SCAN");
  });

  it("two owner columns: a link moved to another end leaves both tables", () => {
    const db = linkedUp();
    run(db, "UPDATE toy_links SET other = 'moved' WHERE id = 'x'");
    run(db, "DELETE FROM toy_links WHERE id = 'd'");
    settle(db, P, 1);
    expect(linked(db)).toEqual(relinked(db));
  });

  it("two tables: a change that only the second table shows is applied", () => {
    const db = linkedUp();
    run(db, "UPDATE toy_links SET weight = 9 WHERE id = 'c'");
    settle(db, P);
    expect(linked(db)).toEqual(relinked(db));
  });

  it("zero writes: blob and integer keys given in another order rewrite nothing", () => {
    const db = linkedUp();
    const writes = countWrites(db, ["toy_ends", "toy_tallies"]);
    run(db, "UPDATE toy_links SET label = label WHERE id IN ('c', 'd', 'x')");
    settle(db, P);
    expect(writes()).toBe(0);
  });

  it("a table left out fails the slice instead of deleting the owner's rows", () => {
    const db = linkedUp();
    const short: ProjectionDefinition = {
      ...P,
      derive: (source, owner) => ({ toy_ends: P.derive(source, owner).toy_ends! }),
    };
    run(db, "UPDATE toy_links SET label = 'new' WHERE id = 'c'");
    const before = [checkpointOf(db, P), linked(db)];
    expect(() => slice(db, short)).toThrow("derived nothing for its table toy_tallies");
    expect([checkpointOf(db, P), linked(db)]).toEqual(before);
  });
});

describe("one slice", () => {
  it("prepares what it needs once, however many owners it applies", () => {
    const prepared = [1, 40].map((owners) => {
      const db = toy(F);
      for (let i = 0; i < owners; i += 1) {
        addItem(db, `i${i}`);
        addRef(db, `r${i}`, `i${i}`, "t");
      }
      let count = 0;
      const prepare = db.prepare.bind(db);
      db.prepare = (sql: string) => {
        if (/table_info|toy_cites/.test(sql)) count += 1;
        return prepare(sql);
      };
      slice(db, F);
      db.prepare = prepare;
      expect(stored(db).cites).toHaveLength(owners);
      return count;
    });
    expect(prepared[1]).toBe(prepared[0]);
  });

  it("busy: only a SQLite result code of BUSY or LOCKED, never the words of an error", () => {
    const db = toy(F);
    addItem(db, "p");
    const parsing: ProjectionDefinition = { ...F, derive: () => JSON.parse("database is locked") as never };
    expect(() => slice(db, parsing)).toThrow(SyntaxError);
    db.exec(
      "CREATE TEMP TRIGGER refuse AFTER INSERT ON toy_cites BEGIN SELECT RAISE(ABORT, 'database is locked'); END",
    );
    addRef(db, "r", "p", "q");
    expect(() => slice(db, F)).toThrow("database is locked");
  });
});

describe("key -> owner", () => {
  it("key owner: a key another owner still holds fails the slice whole instead of being taken over", () => {
    // The key is `dst` alone here, so two items can derive one key: the fault `sourceKeys` rules out.
    const wrong: ProjectionDefinition = {
      ...F,
      tables: ["toy_first_cite"],
      derive: (db, { id }) => ({ toy_first_cite: all(db, "SELECT dst, src, weight FROM toy_refs WHERE src = ?", id) }),
      onDifference: undefined,
    };
    const db = toy(wrong);
    db.exec("CREATE TABLE toy_first_cite (dst TEXT PRIMARY KEY, src TEXT NOT NULL, weight INTEGER) WITHOUT ROWID");
    for (const id of ["a", "b", "x"]) addItem(db, id);
    addRef(db, "r", "a", "x");
    settle(db, wrong);
    const before = checkpointOf(db, wrong);
    addRef(db, "q", "b", "x", 5);
    expect(() => slice(db, wrong)).toThrow(/UNIQUE constraint failed/);
    expect(all(db, "SELECT * FROM toy_first_cite")).toEqual([{ dst: "x", src: "a", weight: 1 }]);
    expect(checkpointOf(db, wrong)).toBe(before);
  });
});

describe("key order", () => {
  it("key order: keys that UTF-16 sorts otherwise than SQLite are merged as SQLite reads them", () => {
    const db = toy(F);
    addItem(db, "p");
    // U+E000 comes before U+10000 in UTF-8 bytes and after it in UTF-16 units.
    const targets = ["a", "\u{e000}", "\u{10000}", "\u00e9", "e\u0301"];
    for (const [i, dst] of targets.entries()) addRef(db, `r${i}`, "p", dst);
    settle(db, F);
    const writes = countWrites(db);
    run(db, "UPDATE toy_items SET note = 'again' WHERE id = 'p'");
    settle(db, F);
    expect(writes()).toBe(0);
    run(db, "DELETE FROM toy_refs WHERE dst = ?", "\u{e000}");
    settle(db, F);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
  });
});

describe("what derive is given", () => {
  it("derive: the owner's type and id only, never the queue row's op or revision", () => {
    const db = toy(F);
    addItem(db, "p");
    const given: unknown[] = [];
    slice(db, { ...F, derive: (source, owner) => (given.push(owner), F.derive(source, owner)) });
    expect(given).toEqual([{ type: "toy_item", id: "p" }]);
  });
});

describe("advance", () => {
  it("advance: two rows of one revision are applied in one slice of one entity", () => {
    const db = toy(F);
    addItem(db, "a");
    addItem(db, "b");
    addRef(db, "x", "a", "t");
    settle(db, F);
    run(db, "UPDATE toy_refs SET src = 'b' WHERE id = 'x'");
    expect(revisionsOf(db, "a")).toBe(revisionsOf(db, "b"));
    expect(slice(db, F, "changes", 1)).toBe(2);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
    expect(isProjectionCurrent(db, F)).toBe(true);
  });

  it("advance: a budget stops between revisions and the checkpoint stays on the last one applied whole", () => {
    const db = toy(F);
    for (const id of ["a", "b", "c"]) addItem(db, id);
    for (const [id, src] of [
      ["x", "a"],
      ["y", "b"],
      ["z", "c"],
    ] as const)
      addRef(db, id, src, "t");
    let time = 0;
    const result = runProjectionSlice(db, F, "changes", { maxEntities: 3, budgetMs: 1, now: () => time++ });
    expect(result).toEqual({ busy: false, units: 1 });
    expect(checkpointOf(db, F)).toBe(revisionsOf(db, "a"));
    expect(isProjectionCurrent(db, F)).toBe(false);
    expect(stored(db).cites.map((row) => row.src)).toEqual(["a"]);
  });

  it("advance: a failure inside a batch leaves the checkpoint, the rows and the other projection as they were", () => {
    const db = toy(F, S);
    for (const id of ["a", "b", "c"]) addItem(db, id);
    addGroup(db, "g", "one");
    for (const id of ["a", "b", "c"]) run(db, "UPDATE toy_items SET group_id = 'g' WHERE id = ?", id);
    for (const [id, src] of [
      ["x", "a"],
      ["y", "b"],
      ["z", "c"],
    ] as const)
      addRef(db, id, src, "t");
    settle(db, S);
    const sAt = checkpointOf(db, S);
    const before = checkpointOf(db, F);
    expect(() => runProjectionSlice(db, failing(F, "b"), "changes", { maxEntities: 100 })).toThrow("planted");
    expect(checkpointOf(db, F)).toBe(before);
    expect(stored(db).cites).toEqual([]);
    expect(checkpointOf(db, S)).toBe(sAt);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
    settle(db, F);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
  });

  it("advance: an entity rewritten between slices is applied in revision order", () => {
    const db = toy(F);
    // Written in the reverse of their ID order, so a queue read in any other order shows.
    for (const id of ["c", "b", "a"]) addItem(db, id);
    const rewrite = () => run(db, "UPDATE toy_items SET note = note || '.' WHERE id = 'c'");
    const applied: string[] = [];
    const recording: ProjectionDefinition = {
      ...F,
      derive: (source, owner) => (applied.push(owner.id), F.derive(source, owner)),
    };
    for (let i = 0; i < 4; i += 1) {
      slice(db, recording, "changes", 1);
      if (i < 3) rewrite();
    }
    expect(applied).toEqual(["c", "b", "a", "c"]);
    expect(isProjectionCurrent(db, F)).toBe(true);
  });

  it("advance: a slow projection, stopped, does not hold the other back and catches up later", () => {
    const db = toy(F, S);
    addGroup(db, "g", "one");
    for (const id of ["a", "b", "c"]) {
      addItem(db, id, "g");
      addRef(db, `r${id}`, id, "t");
    }
    settle(db, S);
    const slow = checkpointOf(db, S);
    run(db, "DELETE FROM toy_items WHERE id = 'a'");
    addItem(db, "d", "g");
    // S is never stepped, then fails each time.
    for (let i = 0; i < 3; i += 1) expect(() => slice(db, failing(S, "d"))).toThrow("planted");
    settle(db, F, 1);
    expect(checkpointOf(db, S)).toBe(slow);
    expect(queue(db).some((row) => row.startsWith("toy_item:a@") && row.endsWith("delete"))).toBe(true);
    settle(db, S, 1);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
    expect(queue(db).every((row) => row.endsWith("upsert"))).toBe(true);
  });

  it("current: no state row, another version, a pending row or an unfinished walk is not current", () => {
    const db = toy();
    expect(isProjectionCurrent(db, S)).toBe(false);
    seed(db, S);
    expect(isProjectionCurrent(db, S)).toBe(true);
    expect(isProjectionCurrent(db, { ...S, version: 2 })).toBe(false);
    addItem(db, "a");
    expect(isProjectionCurrent(db, S)).toBe(false);
    slice(db, S);
    expect(isProjectionCurrent(db, S)).toBe(true);
    run(db, "INSERT INTO projection_walks VALUES ('s', 'toy_group_label', 'g', NULL)");
    expect(isProjectionCurrent(db, S)).toBe(false);
  });

  it("current: the work of the query over foreign rows above the checkpoint (reported, P2-b)", () => {
    const report: string[] = [];
    for (const foreign of [0, 1_000, 20_000]) {
      const db = toy(F);
      runImmediateTransaction(db, () => {
        for (let i = 0; i < foreign; i += 1) run(db, "INSERT INTO toy_others (id) VALUES (?)", `o${i}`);
      });
      const { result, reads } = observeReads(db, () => isProjectionCurrent(db, F));
      expect(result).toBe(true);
      expect(reads).toHaveLength(1);
      expect(reads[0]!.plan).toContain("idx_record_changes_revision");
      report.push(`foreign rows ${foreign}: vmSteps ${reads[0]!.vmSteps}`);
    }
    console.log(report.join("\n"));
  });
});

describe("walk", () => {
  function walking(): DatabaseSync {
    const db = toy(S);
    addGroup(db, "g", "x");
    for (const id of ["i1", "i2", "i3", "i4", "i5"]) addItem(db, id, "g");
    settle(db, S);
    return db;
  }
  const relabel = (db: DatabaseSync, label: string) => run(db, "UPDATE toy_groups SET label = ?", label);
  const position = (db: DatabaseSync) =>
    (db.prepare("SELECT position FROM projection_walks").get() as { position: string | null } | undefined)?.position;

  it("walk: X to Y to X halfway starts over", () => {
    const db = walking();
    relabel(db, "y");
    slice(db, S);
    expect(isProjectionCurrent(db, S)).toBe(false);
    slice(db, S, "walk", 2);
    expect(position(db)).toBe("i2");
    relabel(db, "x");
    slice(db, S);
    expect(position(db)).toBeNull();
    settle(db, S, 2);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
  });

  it("walk: a batch that fails is resumed from where it stood", () => {
    const db = walking();
    relabel(db, "y");
    slice(db, S);
    slice(db, S, "walk", 2);
    expect(() => slice(db, failing(S, "i4"), "walk", 2)).toThrow("planted");
    expect(position(db)).toBe("i2");
    expect(isProjectionCurrent(db, S)).toBe(false);
    slice(db, S, "walk", 2);
    slice(db, S, "walk", 2);
    expect(position(db)).toBeUndefined();
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
  });

  it("walk: two groups walked at once are each finished", () => {
    const db = walking();
    addGroup(db, "h", "x");
    for (const id of ["j1", "j2", "j3"]) addItem(db, id, "h");
    settle(db, S);
    relabel(db, "y");
    slice(db, S);
    expect(all(db, "SELECT entity_id FROM projection_walks")).toHaveLength(2);
    settle(db, S, 1);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
  });

  it("missing source: an input group and entities that are gone derive nothing", () => {
    const db = walking();
    relabel(db, "y");
    run(db, "DELETE FROM toy_groups");
    settle(db, S);
    expect(stored(db).labels).toEqual([]);
    expect(queue(db).filter((row) => !row.endsWith("upsert"))).toEqual([]);
  });
});

describe("reclaim", () => {
  /** X is an item of a labelled group, both projections up to date; `old` runs F only. */
  function deleted(): DatabaseSync {
    const db = toy(F, S);
    addGroup(db, "g", "one");
    addItem(db, "x", "g");
    addItem(db, "y", "g");
    addRef(db, "r", "x", "y");
    settle(db, F);
    settle(db, S);
    return db;
  }
  const xQueued = (db: DatabaseSync) => queue(db).some((row) => row.startsWith("toy_item:x@"));

  it("R1: an unknown projection's row holds the bound", () => {
    const db = deleted();
    run(db, "DELETE FROM toy_items WHERE id = 'x'");
    settle(db, F);
    slice(db, F);
    expect(xQueued(db)).toBe(true);
    settle(db, S);
    slice(db, F);
    expect(labelRowsOf(db, "x")).toEqual([]);
    expect(
      queue(db)
        .map((row) => row.split("@")[0])
        .sort(),
    ).toEqual(["toy_item:y"]);
  });

  it("R2: a higher version under the same name holds the bound and is not written", () => {
    const db = toy(S);
    seed(db, { ...F, version: 2 });
    addGroup(db, "g", "one");
    addItem(db, "x", "g");
    settle(db, { ...F, version: 2 });
    settle(db, S);
    run(db, "DELETE FROM toy_items WHERE id = 'x'");
    const before = checkpointOf(db, F);
    expect(slice(db, F)).toBe(0);
    settle(db, S);
    slice(db, S);
    expect(checkpointOf(db, F)).toBe(before);
    expect(xQueued(db)).toBe(true);
    settle(db, { ...F, version: 2 });
    expect(stored(db).cites).toEqual([]);
    expect(xQueued(db)).toBe(false);
  });

  it("R3: a projection without a state row does not hold the bound", () => {
    const db = deleted();
    registry.drop(db, S);
    run(db, "DELETE FROM toy_items WHERE id = 'x'");
    settle(db, F);
    slice(db, F);
    expect(xQueued(db)).toBe(false);
    // Coming back is a reset and a build (a later commit): no row of x.
    registry.startBuild(db, "s");
    registry.enumerateLabels(db);
    settle(db, S);
    expect(labelRowsOf(db, "x")).toEqual([]);
  });

  it("R4a: foreign types pass with no work and never pile up", () => {
    const db = toy(F, OTHERS);
    addItem(db, "a");
    for (let round = 0; round < 5; round += 1) {
      addRef(db, `r${round}`, "a", `t${round}`);
      for (let i = 0; i < 20; i += 1) {
        run(db, "INSERT INTO toy_others (id) VALUES (?)", `o${round}-${i}`);
        run(db, "DELETE FROM toy_others WHERE id = ?", `o${round}-${i}`);
      }
      settle(db, F, 1);
      settle(db, OTHERS, 1);
    }
    for (let i = 0; i < 200; i += 1) slice(db, F, "changes", 1);
    expect(queue(db)).toHaveLength(1);
    expect(isProjectionCurrent(db, F) && isProjectionCurrent(db, OTHERS)).toBe(true);
  });

  it("R4b: a slice that ran no rule stops at what it read", () => {
    const db = toy(F);
    for (const id of ["b1", "b2", "b3"]) run(db, "INSERT INTO toy_others (id) VALUES (?)", id);
    addItem(db, "a");
    addRef(db, "r", "a", "t");
    slice(db, F, "changes", 1);
    expect(checkpointOf(db, F)).toBe(revisionsOf(db, "b1"));
    expect(isProjectionCurrent(db, F)).toBe(false);
    for (let i = 0; i < 2; i += 1) slice(db, F, "changes", 1);
    expect(isProjectionCurrent(db, F)).toBe(false);
    slice(db, F, "changes", 1);
    expect(isProjectionCurrent(db, F)).toBe(true);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
  });

  it("R6: a projection nobody runs holds the bound until its row is removed", () => {
    const db = toy(F);
    run(db, "INSERT INTO projection_state (name, version, last_revision) VALUES ('gone', 1, 0)");
    addItem(db, "a");
    run(db, "DELETE FROM toy_items WHERE id = 'a'");
    settle(db, F);
    slice(db, F);
    expect(queue(db)).toHaveLength(1);
    run(db, "DELETE FROM projection_state WHERE name = 'gone'");
    slice(db, F);
    expect(queue(db)).toEqual([]);
  });

  it("R7: a projection being built holds the bound at the revision its build started", () => {
    const db = deleted();
    registry.drop(db, S);
    registry.startBuild(db, "s");
    registry.enumerateLabels(db);
    const buildFrom = revisionOf(db);
    run(db, "DELETE FROM toy_items WHERE id = 'x'");
    for (let i = 0; i < 3; i += 1) addItem(db, `n${i}`);
    settle(db, F);
    slice(db, F);
    expect(checkpointOf(db, F)).toBeGreaterThan(buildFrom);
    expect(xQueued(db)).toBe(true);
    settle(db, S);
    slice(db, S);
    expect(labelRowsOf(db, "x")).toEqual([]);
    expect(xQueued(db)).toBe(false);
  });

  it("P2-c a: a deleted row at the bound is reclaimed and the next one is not", () => {
    const db = toy();
    for (const id of ["a", "b"]) addItem(db, id);
    run(db, "DELETE FROM toy_items WHERE id = 'a'");
    registry.startBuild(db, "s");
    run(db, "DELETE FROM toy_items WHERE id = 'b'");
    expect(revisionsOf(db, "b")).toBe(revisionsOf(db, "a")! + 1);
    slice(db, F);
    expect(queue(db).map((row) => row.split("@")[0])).toEqual(["toy_item:b"]);
    run(db, "UPDATE projection_state SET last_revision = ?", revisionsOf(db, "b")!);
    slice(db, F);
    expect(queue(db)).toEqual([]);
  });

  it("P2-c b: registering a build beside a reclaim on another connection loses no row above its start", () => {
    for (const reclaimFirst of [true, false]) {
      const db = toy();
      addItem(db, "a");
      run(db, "DELETE FROM toy_items WHERE id = 'a'");
      if (reclaimFirst) slice(db, F);
      registry.startBuild(db, "s");
      const buildFrom = revisionOf(db);
      addItem(db, "b");
      run(db, "DELETE FROM toy_items WHERE id = 'b'");
      if (!reclaimFirst) slice(db, F);
      slice(db, F);
      expect(revisionsOf(db, "b")).toBeGreaterThan(buildFrom);
    }
  });

  /** The VM steps of each reclaim statement run by `action`. */
  function reclaimSteps(action: () => void): number[] {
    const prototype = StatementSync.prototype as unknown as { run: (...values: unknown[]) => unknown };
    const original = prototype.run;
    const steps: number[] = [];
    prototype.run = function (this: StatementSync & { stat(name: string): number }, ...values: unknown[]) {
      const result = original.apply(this, values);
      if (this.sourceSQL.startsWith("DELETE FROM record_changes")) steps.push(this.stat("vmStep"));
      return result;
    };
    try {
      action();
    } finally {
      prototype.run = original;
    }
    return steps;
  }

  it("R8: a jump of the bound drains in bounded slices, whatever the number of live entities", ({ skip }) => {
    skip(!vmStepsAvailable(), "Node counts a statement's VM steps from 26 on");
    const costs: number[] = [];
    for (const live of [100, 100_000]) {
      const db = toy(F);
      registry.startBuild(db, "s");
      runImmediateTransaction(db, () => {
        for (let i = 0; i < live; i += 1) run(db, "INSERT INTO toy_others (id) VALUES (?)", `o${i}`);
        for (let i = 0; i < 2_000; i += 1) {
          run(db, "INSERT INTO toy_others (id) VALUES (?)", `gone${i}`);
          run(db, "DELETE FROM toy_others WHERE id = ?", `gone${i}`);
        }
      });
      run(db, "UPDATE projection_state SET last_revision = ? WHERE name = 's'", revisionOf(db));
      run(db, "UPDATE projection_state SET last_revision = ? WHERE name = 'f'", revisionOf(db));
      const size = () => (db.prepare("SELECT COUNT(*) AS n FROM record_changes").get() as { n: number }).n;
      const drained: number[] = [];
      const steps: number[] = [];
      // F is current from here on: only reclaim is left, in the slices that move nothing.
      for (let i = 0; i < 4; i += 1) {
        const before = size();
        steps.push(...reclaimSteps(() => slice(db, F, "changes", 500)));
        drained.push(before - size());
      }
      expect(drained).toEqual([500, 500, 500, 500]);
      expect(size()).toBe(live);
      expect(steps).toHaveLength(4);
      costs.push(steps[0]!);
    }
    console.log(`reclaim vmSteps with 100 and 100000 live entities: ${costs.join(", ")}`);
    expect(costs[1]).toBe(costs[0]);
  }, 60_000);
});

describe("fairness", () => {
  it("fairness: a row is applied within its bound whatever else is written, and a hot entity blocks no one", () => {
    const db = toy(F, S);
    const ahead = Array.from({ length: 7 }, (_, i) => `k${6 - i}`);
    addItem(db, "z-hot");
    settle(db, F);
    for (const id of ahead) addItem(db, id);
    addItem(db, "x");
    addRef(db, "rx", "x", "t");
    const max = 3;
    const prefix = all<{ revision: number }>(
      db,
      "SELECT revision FROM record_changes WHERE revision > ? ORDER BY revision",
      checkpointOf(db, F),
    ).map((row) => row.revision);
    let writes = 0;
    const slices = Math.ceil(prefix.length / max);
    for (let i = 1; i <= slices; i += 1) {
      addItem(db, `later${writes++}`);
      run(db, "UPDATE toy_items SET note = note || '.' WHERE id = 'z-hot'");
      slice(db, F, "changes", max);
      expect(checkpointOf(db, F)).toBeGreaterThanOrEqual(prefix[Math.min(i * max, prefix.length) - 1]!);
    }
    expect(stored(db).cites).toEqual([{ src: "x", dst: "t", weight: 1 }]);
    // The hot entity, rewritten between every two slices, is reported pending; once it stops it is applied.
    for (let i = 0; i < 5; i += 1) {
      addRef(db, `hot${i}`, "z-hot", `h${i}`);
      expect(isProjectionCurrent(db, F)).toBe(false);
      slice(db, F, "changes", max);
      addRef(db, `hot-again${i}`, "z-hot", `g${i}`);
    }
    settle(db, F, max);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
  });
});

describe("seeded histories", () => {
  /** A small linear congruential generator: the same seed gives the same history. */
  function random(seedValue: number): (bound: number) => number {
    let state = seedValue * 2654435761 + 1;
    return (bound) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * bound);
    };
  }

  /**
   * After every step, for each projection with a state row and each item: its rows equal `derive`, or a queue row above the
   * checkpoint, or an unfinished walk, will bring them to it.
   */
  function invariant(db: DatabaseSync, at: string, building: boolean): void {
    for (const projection of [F, S]) {
      const state = db.prepare("SELECT last_revision FROM projection_state WHERE name = ?").get(projection.name) as
        { last_revision: number } | undefined;
      if (!state || (projection === S && building)) continue;
      const above = new Set(
        all(
          db,
          "SELECT entity_type || ':' || entity_id AS k FROM record_changes WHERE revision > ?",
          state.last_revision,
        ).map((row) => row.k),
      );
      const walks = all(db, "SELECT entity_id, position FROM projection_walks WHERE name = ?", projection.name);
      const facts = rebuilt(db);
      const kept = stored(db);
      for (let n = 0; n < 8; n += 1) {
        const id = `i${n}`;
        const [want, have] =
          projection === F
            ? [facts.cites.filter((row) => row.src === id), kept.cites.filter((row) => row.src === id)]
            : [facts.labels.filter((row) => row.item === id), kept.labels.filter((row) => row.item === id)];
        if (JSON.stringify(want) === JSON.stringify(have) || above.has(`toy_item:${id}`)) continue;
        const group = (
          db.prepare("SELECT group_id FROM toy_items WHERE id = ?").get(id) as { group_id: string | null } | undefined
        )?.group_id;
        const walked =
          projection === S &&
          (above.has(`toy_group_label:${group}`) ||
            walks.some((walk) => walk.entity_id === group && (walk.position === null || id > String(walk.position))));
        expect(walked, `${at}: ${projection.name} ${id} has ${JSON.stringify(have)} for ${JSON.stringify(want)}`).toBe(
          true,
        );
      }
      if (projection === F) {
        const counted = new Map<unknown, { refs: number; total: number }>();
        for (const row of kept.cites) {
          const entry = counted.get(row.dst) ?? { refs: 0, total: 0 };
          counted.set(row.dst, { refs: entry.refs + 1, total: entry.total + Number(row.weight) });
        }
        expect(kept.cited, `${at}: counters`).toEqual(
          [...counted]
            .map(([dst, entry]) => ({ dst, ...entry }))
            .sort((a, b) => (String(a.dst) < String(b.dst) ? -1 : 1)),
        );
      }
    }
  }

  function history(seedValue: number): void {
    const pick = random(seedValue);
    const db = toy(F, S, P);
    const item = () => `i${pick(8)}`;
    const group = () => `g${pick(3)}`;
    const other = () => `i${pick(4)}`;
    let building: "off" | "started" | "ready" = "ready";
    for (let n = 0; n < 3; n += 1) addGroup(db, `g${n}`, "a");
    let time = 0;
    let serial = 0;
    for (let step = 0; step < 220; step += 1) {
      const at = `seed ${seedValue} step ${step}`;
      const action = pick(24);
      if (action === 0) {
        const into = group();
        const exists = db.prepare("SELECT 1 FROM toy_groups WHERE id = ?").get(into) !== undefined;
        addItem(db, item(), exists && pick(3) !== 0 ? into : null);
      } else if (action === 1) run(db, "DELETE FROM toy_items WHERE id = ?", item());
      else if (action === 2) run(db, "UPDATE toy_items SET note = note || '.' WHERE id = ?", item());
      else if (action === 3) {
        const src = item();
        addItem(db, src);
        addRef(db, `r${serial++}`, src, item(), 1 + pick(3));
      } else if (action === 4) run(db, "DELETE FROM toy_refs WHERE rowid = (SELECT MIN(rowid) FROM toy_refs)");
      else if (action === 5) run(db, "UPDATE toy_refs SET weight = weight + 1 WHERE src = ?", item());
      else if (action === 6) {
        const to = item();
        addItem(db, to);
        run(db, "UPDATE toy_refs SET src = ? WHERE rowid = (SELECT MAX(rowid) FROM toy_refs)", to);
      } else if (action === 7) run(db, "UPDATE toy_groups SET label = ? WHERE id = ?", ["a", "b"][pick(2)]!, group());
      else if (action === 8) {
        if (pick(3) === 0) run(db, "DELETE FROM toy_groups WHERE id = ?", group());
        else addGroup(db, group(), "a");
      } else if (action === 9) run(db, "UPDATE toy_items SET group_id = ? WHERE id = ?", null, item());
      else if (action >= 10 && action <= 17) {
        const projection = pick(2) === 0 ? F : S;
        const work = projection === S && pick(3) === 0 ? "walk" : "changes";
        const used = pick(12) === 0 ? failing(projection, item()) : projection;
        const options = {
          maxEntities: 1 + pick(3),
          ...(pick(4) === 0 ? { budgetMs: 1, now: () => time++ } : {}),
        };
        try {
          runProjectionSlice(db, used, work, options);
        } catch (error) {
          expect(String(error)).toContain("planted");
        }
      } else if (action === 18 && pick(3) === 0) {
        if (building === "ready") {
          registry.drop(db, S);
          building = "off";
        } else if (building === "off") {
          registry.startBuild(db, "s");
          building = "started";
        }
      } else if (action === 19 && building === "started") {
        registry.enumerateLabels(db);
        building = "ready";
      } else if (action === 20) addLink(db, `k${serial++}`, item(), other(), 1 + pick(3), ["a", "b"][pick(2)]!);
      else if (action === 21) {
        run(db, "DELETE FROM toy_links WHERE rowid = (SELECT MIN(rowid) FROM toy_links)");
      } else if (action === 22) {
        run(
          db,
          `UPDATE toy_links SET ${pick(2) === 0 ? "weight = weight + 1" : "label = label || '.'"} WHERE item = ?`,
          item(),
        );
      } else if (action === 23) {
        if (pick(2) === 0) run(db, "UPDATE toy_links SET other = ? WHERE item = ?", other(), item());
        else run(db, "UPDATE toy_links SET item = ? WHERE other = ?", item(), other());
        slice(db, P, "changes", 1 + pick(3));
      }
      invariant(db, at, building === "started");
    }
    if (building === "started") registry.enumerateLabels(db);
    const live = building === "off" ? [F, P] : [F, S, P];
    for (const projection of live) settle(db, projection, 3);
    for (let i = 0; i < 200; i += 1) slice(db, F, "changes", 3);
    expect(linked(db), `seed ${seedValue} links`).toEqual(relinked(db));
    const facts = rebuilt(db);
    expect(stored(db), `seed ${seedValue}`).toEqual({ ...facts, labels: building === "off" ? [] : facts.labels });
    expect(
      queue(db).filter((row) => !row.endsWith("upsert")),
      `seed ${seedValue}`,
    ).toEqual([]);
  }

  it("seeded histories: rows stay explained at every step and equal a rebuild at rest", () => {
    for (let seedValue = 1; seedValue <= 30; seedValue += 1) {
      history(seedValue);
      for (const db of open.splice(0)) db.close();
    }
  }, 60_000);
});
