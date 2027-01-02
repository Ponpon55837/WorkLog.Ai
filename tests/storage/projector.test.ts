import { type DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyDeletions,
  isProjectionCurrent,
  resetProjection,
  runProjectionSlice,
  type ProjectionDefinition,
  projectionStanding,
} from "../../packages/storage/src/projector/projector.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { KeptCountError } from "../../packages/storage/src/projector/row-difference.js";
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
import { RANKED_TABLES } from "../helpers/version-rank.js";
import { insertProject } from "../helpers/project-rows.js";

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
    slice(db, projection, "walk", max);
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

/** `failOn` makes the rule meet a SQLite error for one owner, which fails the slice. */
function failing(projection: ProjectionDefinition, failOn: string): ProjectionDefinition {
  return {
    ...projection,
    derive: (db, owner) => {
      if (owner.id === failOn) db.prepare("SELECT * FROM planted_failure");
      return projection.derive(db, owner);
    },
  };
}

/** `derive` holds a part of its reading back `times` times for each owner before it answers. */
function inParts(projection: ProjectionDefinition, times: number): ProjectionDefinition {
  const asked = new Map<string, number>();
  return {
    ...projection,
    derive: (db, owner) => {
      const before = asked.get(owner.id) ?? 0;
      asked.set(owner.id, before === times ? 0 : before + 1);
      return before === times ? projection.derive(db, owner) : { rows: {}, unfinished: true };
    },
  };
}

const revisionsOf = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT revision FROM record_changes WHERE entity_id = ?").get(id) as { revision: number } | undefined)
    ?.revision;

const reset = (db: DatabaseSync, projection: ProjectionDefinition) =>
  runImmediateTransaction(db, () => resetProjection(db, projection));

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
      derive: (source, owner) => ({ rows: { toy_ends: P.derive(source, owner).rows.toy_ends! } }),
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
    addRef(db, "s", "p", "s");
    const parsing: ProjectionDefinition = { ...F, onDifference: () => JSON.parse("database is locked") as never };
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
      aggregates: [],
      derive: (db, { id }) => ({
        rows: { toy_first_cite: all(db, "SELECT dst, src, weight FROM toy_refs WHERE src = ?", id) },
      }),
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

  it("walk: a slice ends at the first owner that finds the time budget used, and goes on from there", () => {
    const db = walking();
    relabel(db, "y");
    slice(db, S);
    let time = 0;
    const walk = () =>
      runProjectionSlice(db, S, "walk", { maxEntities: 100, budgetMs: 20, now: () => (time += 10) - 10 });
    expect(walk()).toEqual({ busy: false, units: 2 });
    expect(position(db)).toBe("i2");
    time = 0;
    expect(runProjectionSlice(db, S, "walk", { maxEntities: 100, budgetMs: 0, now: () => time })).toEqual({
      busy: false,
      units: 1,
    });
    expect(position(db)).toBe("i3");
    settle(db, S);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
  });

  it("parts: an owner not finished in a slice's budget is taken up again there, in changes and in both walks", () => {
    const db = walking();
    const parts = inParts(S, 2);
    const once = (work: "changes" | "walk") =>
      runProjectionSlice(db, parts, work, { maxEntities: 100, budgetMs: 0, now: () => 0 });
    addItem(db, "i0", "g");
    const before = checkpointOf(db, S);
    for (const units of [0, 0]) expect(once("changes")).toEqual({ busy: false, units });
    expect(checkpointOf(db, S)).toBe(before);
    expect(once("changes")).toEqual({ busy: false, units: 1 });
    relabel(db, "y");
    slice(db, S);
    for (const units of [0, 0, 1]) expect(once("walk")).toEqual({ busy: false, units });
    expect(position(db)).toBe("i0");
    reset(db, S);
    for (const units of [0, 0, 1]) expect(once("walk")).toEqual({ busy: false, units });
    settle(db, parts);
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

describe("build", () => {
  /** An S whose version 2 derives a label with a mark, so rows of the two versions differ. */
  const S2: ProjectionDefinition = {
    ...S,
    version: 2,
    derive: (db, owner) => ({
      rows: { toy_labels: S.derive(db, owner).rows.toy_labels!.map((row) => ({ ...row, label: `${row.label}!` })) },
    }),
  };

  /** Facts that no queue row names: only a walk over the owners can find them. */
  function unqueued(db: DatabaseSync): void {
    run(db, "DELETE FROM record_changes");
  }

  /** The owners `derive` is called for, in order. */
  function derivations(projection: ProjectionDefinition): { projection: ProjectionDefinition; seen: string[] } {
    const seen: string[] = [];
    return {
      seen,
      projection: {
        ...projection,
        derive: (db, owner) => (seen.push(`${owner.type}:${owner.id}`), projection.derive(db, owner)),
      },
    };
  }

  const positionOf = (db: DatabaseSync, name: string) =>
    (
      db.prepare("SELECT position FROM projection_walks WHERE name = ? AND entity_type = ''").get(name) as
        { position: string | null } | undefined
    )?.position;

  function facts(): DatabaseSync {
    const db = toy();
    addGroup(db, "g", "one");
    for (const id of ["i1", "i2", "i3", "i4", "i5"]) addItem(db, id, "g");
    addRef(db, "x", "i1", "i2", 2);
    unqueued(db);
    return db;
  }

  it("build: a projection with no state row is emptied, aggregates and all, and built by its slices", () => {
    const db = facts();
    run(db, "INSERT INTO toy_cites VALUES ('old', 'gone', 1)");
    run(db, "INSERT INTO toy_cited VALUES ('gone', 1, 1)");
    expect(isProjectionCurrent(db, F)).toBe(false);
    expect(slice(db, F)).toBe(0);
    expect(positionOf(db, "f")).toBeNull();
    expect(checkpointOf(db, F)).toBe(revisionOf(db));
    expect(isProjectionCurrent(db, F)).toBe(false);
    settle(db, F, 2);
    expect(stored(db)).toMatchObject({ cites: rebuilt(db).cites, cited: rebuilt(db).cited });
  });

  it("build: an upgrade halfway starts the walk over, and what was walked is derived again", () => {
    const db = facts();
    settle(db, S);
    reset(db, S);
    slice(db, S);
    slice(db, S, "walk", 2);
    expect(positionOf(db, "s")).toBe("i2");
    slice(db, S2, "changes");
    expect(positionOf(db, "s")).toBeNull();
    settle(db, S2, 2);
    expect(stored(db).labels).toEqual(rebuilt(db).labels.map((row) => ({ ...row, label: `${row.label}!` })));
  });

  it("build: a group input changed during the build is walked for the owners already passed", () => {
    const db = facts();
    slice(db, S);
    slice(db, S, "walk", 2);
    run(db, "UPDATE toy_groups SET label = 'two'");
    settle(db, S, 2);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
  });

  it("build: a change behind the position is still applied when the walk has ended", () => {
    const db = facts();
    slice(db, F);
    slice(db, F, "walk", 2);
    run(db, "UPDATE toy_refs SET weight = 7 WHERE id = 'x'");
    slice(db, F, "walk", 100);
    expect(isProjectionCurrent(db, F)).toBe(false);
    settle(db, F);
    expect(stored(db)).toMatchObject({ cites: rebuilt(db).cites, cited: rebuilt(db).cited });
  });

  it("build: owners of two types are each derived once, one a batch, with owners leaving on both sides", () => {
    const db = toy();
    for (const [id, item, other] of [
      ["1", "a", "a"],
      ["2", "b", "b"],
      ["3", "c", "c"],
    ] as const)
      addLink(db, id, item, other);
    unqueued(db);
    const { projection, seen } = derivations(P);
    slice(db, projection);
    for (let step = 0; step < 20 && positionOf(db, "p") !== undefined; step += 1) {
      slice(db, projection, "walk", 1);
      // An owner behind the position leaves; later one joins behind it and one ahead.
      if (step === 1) run(db, "DELETE FROM toy_links WHERE id = '1'");
      if (step === 2) addLink(db, "0", "a0", "z");
    }
    settle(db, projection, 1);
    expect(linked(db)).toEqual(relinked(db));
    expect(new Set(seen)).toEqual(
      new Set([
        "toy_item:a",
        "toy_item:b",
        "toy_item:c",
        "toy_item:a0",
        "toy_other:a",
        "toy_other:b",
        "toy_other:c",
        "toy_other:z",
      ]),
    );
  });

  it("higher version: a projection stored above the code is neither written nor reset, and holds the bound", () => {
    const db = facts();
    settle(db, S2);
    run(db, "DELETE FROM toy_items WHERE id = 'i1'");
    addItem(db, "i9", "g");
    run(db, "INSERT INTO projection_walks VALUES ('s', 'toy_group_label', 'g', 'i3')");
    run(db, "INSERT INTO projection_skips VALUES ('s', 'toy_item', 'i2', 'oversized', NULL)");
    const held = () => [
      checkpointOf(db, S),
      all(db, "SELECT version FROM projection_state WHERE name = 's'"),
      all(db, "SELECT * FROM projection_walks"),
      all(db, "SELECT * FROM projection_skips"),
      stored(db).labels,
    ];
    const before = held();
    expect(slice(db, S)).toBe(0);
    expect(slice(db, S, "walk")).toBe(0);
    reset(db, S);
    expect(held()).toEqual(before);
    expect(isProjectionCurrent(db, S)).toBe(false);
    slice(db, F);
    settle(db, F);
    expect(queue(db).some((row) => row.startsWith("toy_item:i1@"))).toBe(true);
  });

  it("current: not while the walk over all owners stands, whatever else is true", () => {
    const db = facts();
    slice(db, S);
    expect(queue(db).filter((row) => row.startsWith("toy_group_label"))).toEqual([]);
    expect(isProjectionCurrent(db, S)).toBe(false);
    slice(db, S, "walk");
    expect(isProjectionCurrent(db, S)).toBe(true);
    run(db, "INSERT INTO projection_walks VALUES ('s', 'toy_group_label', 'g', NULL)");
    expect(isProjectionCurrent(db, S)).toBe(false);
  });

  /** S that reports a skip for an item with a "?" note, and cannot derive one with a "!". */
  const S_MARKS: ProjectionDefinition = {
    ...S,
    derive: (db, owner) => {
      const note = all<{ note: string }>(db, "SELECT note FROM toy_items WHERE id = ?", owner.id)[0]?.note ?? "";
      if (note.includes("!")) JSON.parse("database is locked");
      return {
        ...S.derive(db, owner),
        skips: note.includes("?") ? [{ reason: "invalid_path", projectId: "proj" }] : [],
      };
    },
  };
  const skipRows = (db: DatabaseSync) =>
    all(db, "SELECT entity_id AS id, reason, project_id AS project FROM projection_skips ORDER BY id");
  const note = (db: DatabaseSync, id: string, text: string) =>
    run(db, "UPDATE toy_items SET note = ? WHERE id = ?", text, id);

  it("skips: written with the owner's rows, and gone with the cause, the owner or a reset", () => {
    const db = facts();
    settle(db, S_MARKS);
    note(db, "i1", "?");
    note(db, "i2", "??");
    note(db, "i3", "?");
    settle(db, S_MARKS);
    expect(skipRows(db)).toEqual(["i1", "i2", "i3"].map((id) => ({ id, reason: "invalid_path", project: "proj" })));
    expect(stored(db).labels).toHaveLength(5);
    note(db, "i1", "");
    run(db, "DELETE FROM toy_items WHERE id = 'i2'");
    settle(db, S_MARKS);
    expect(skipRows(db).map((row) => row.id)).toEqual(["i3"]);
    reset(db, S_MARKS);
    expect(skipRows(db)).toEqual([]);
  });

  it("derive throws: that owner has no rows and one skip, the others and the checkpoint go on", () => {
    const db = facts();
    settle(db, S_MARKS);
    note(db, "i1", "!");
    note(db, "i2", "x");
    run(db, "UPDATE toy_groups SET label = 'two'");
    expect(runProjectionSlice(db, S_MARKS, "changes", { maxEntities: 100 })).toEqual({ busy: false, units: 3 });
    settle(db, S_MARKS);
    expect(skipRows(db)).toEqual([{ id: "i1", reason: "derive_failed", project: null }]);
    expect(stored(db).labels).toEqual(rebuilt(db).labels.filter((row) => row.item !== "i1"));
    note(db, "i1", "");
    settle(db, S_MARKS);
    expect(skipRows(db)).toEqual([]);
    expect(stored(db).labels).toEqual(rebuilt(db).labels);
  });

  it("derive throws: the skip is of the owner's project where the projection tells it, else of every one", () => {
    const db = facts();
    const TOLD = {
      ...S_MARKS,
      projectOf: { toy_item: "SELECT 'project of ' || id AS project_id FROM toy_items WHERE id = ? AND id <> 'i2'" },
    };
    for (const id of ["i1", "i2"]) note(db, id, "!");
    settle(db, TOLD);
    expect(skipRows(db)).toEqual([
      { id: "i1", reason: "derive_failed", project: "project of i1" },
      { id: "i2", reason: "derive_failed", project: null },
    ]);
    const skipped = (project: string) => projectionStanding(db, { projection: TOLD }, [project])?.skipped;
    expect([skipped("project of i1"), skipped("another")]).toEqual([true, true]);
    run(db, "DELETE FROM toy_items WHERE id = 'i2'");
    settle(db, TOLD);
    expect([skipped("project of i1"), skipped("another")]).toEqual([true, false]);
  });

  it("the product's projections tell the project of every owner", () => {
    const db = toy();
    const at = "2026-01-01T00:00:00.000Z";
    insertProject(db, { id: "p", name: "p", root_path: "/p", status: "tracked", created_at: at, updated_at: at });
    run(
      db,
      `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at)
       VALUES ('session', 'p', 'k', 't', 's', 'finalized', ?, ?)`,
      at,
      at,
    );
    run(
      db,
      `INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, status, created_at, updated_at)
       VALUES ('knowledge', 'p', 'k', 'decision', 't', 'b', 'active', ?, ?)`,
      at,
      at,
    );
    run(
      db,
      `INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at)
       VALUES ('knowledge_page', 'p', 's', 't', 'q', ?, ?)`,
      at,
      at,
    );
    for (const { name, sourceKeys, projectOf } of PROJECTIONS) {
      for (const type of Object.keys(sourceKeys)) {
        const id = type === "page_project" ? "p" : type;
        expect(all(db, projectOf![type]!, id), `${name} ${type}`).toEqual([{ project_id: "p" }]);
      }
    }
  });

  it("derive throws in the build: the build finishes around it", () => {
    const db = facts();
    note(db, "i3", "!");
    unqueued(db);
    settle(db, S_MARKS, 2);
    expect(skipRows(db).map((row) => row.id)).toEqual(["i3"]);
    expect(stored(db).labels.map((row) => row.item)).toEqual(["i1", "i2", "i4", "i5"]);
  });

  it("derive meets a SQLite error: the slice is rolled back whole and no skip is kept", () => {
    const db = facts();
    settle(db, S);
    note(db, "i1", "a");
    note(db, "i2", "a");
    const before = [checkpointOf(db, S), stored(db).labels];
    expect(() => slice(db, failing(S, "i2"))).toThrow("planted_failure");
    expect([checkpointOf(db, S), stored(db).labels]).toEqual(before);
    expect(skipRows(db)).toEqual([]);
  });

  it("derive wrapping a SQLite error: still SQLite's, and a BUSY one is busy", () => {
    const db = facts();
    settle(db, S);
    note(db, "i1", "a");
    const locked: ProjectionDefinition = {
      ...S,
      derive: () => {
        throw new Error("wrapped", { cause: Object.assign(new Error("locked"), { errcode: 5 }) });
      },
    };
    expect(runProjectionSlice(db, locked, "changes", { maxEntities: 10 })).toEqual({ busy: true });
    expect(skipRows(db)).toEqual([]);
  });

  it("tables: none has a DELETE trigger or is referenced, so a reset empties them without touching rows one by one", () => {
    const db = toy();
    const tables = [...PROJECTIONS, F, S, P, OTHERS].flatMap((projection) => [
      ...projection.tables,
      ...projection.aggregates,
    ]);
    for (const table of tables) {
      const deletes = all(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND sql LIKE '%DELETE ON%'",
        table,
      );
      expect(deletes, table).toEqual([]);
      // The version ledger exempts the rule's writes because no projection table is exported.
      expect(RANKED_TABLES, table).not.toContain(table);
      const references = all(
        db,
        `SELECT m.name FROM sqlite_master AS m, pragma_foreign_key_list(m.name) AS f
         WHERE m.type = 'table' AND f."table" = ?`,
        table,
      );
      expect(references, table).toEqual([]);
    }
    expect((db.prepare("PRAGMA secure_delete").get() as { secure_delete: number }).secure_delete).toBe(0);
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
    reset(db, S);
    run(db, "DELETE FROM toy_items WHERE id = 'x'");
    settle(db, F);
    slice(db, F);
    expect(xQueued(db)).toBe(false);
    // Coming back is a build from the facts: no row of x.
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
    reset(db, S);
    slice(db, S);
    const buildFrom = checkpointOf(db, S);
    // Past x: the walk has already copied it.
    slice(db, S, "walk", 1);
    expect(labelRowsOf(db, "x")).toHaveLength(1);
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
    seed(db, S);
    run(db, "DELETE FROM toy_items WHERE id = 'b'");
    expect(revisionsOf(db, "b")).toBe(revisionsOf(db, "a")! + 1);
    slice(db, F);
    expect(queue(db).map((row) => row.split("@")[0])).toEqual(["toy_item:b"]);
    run(db, "UPDATE projection_state SET last_revision = ?", revisionsOf(db, "b")!);
    slice(db, F);
    expect(queue(db)).toEqual([]);
  });

  it("P2-c b: registering a state row beside a reclaim loses no row above its checkpoint", () => {
    for (const reclaimFirst of [true, false]) {
      const db = toy();
      addItem(db, "a");
      run(db, "DELETE FROM toy_items WHERE id = 'a'");
      if (reclaimFirst) slice(db, F);
      seed(db, S);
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
      seed(db, S);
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

  /** An item whose note has "!" cannot be derived by F; one with "?" is read with a reported skip by S. */
  const marked = (db: DatabaseSync, id: string, mark: string): boolean =>
    all<{ note: string }>(db, "SELECT note FROM toy_items WHERE id = ?", id).some((row) => row.note.includes(mark));

  const F_BAD: ProjectionDefinition = {
    ...F,
    derive: (db, owner) => {
      if (marked(db, owner.id, "!")) JSON.parse("database is locked");
      return F.derive(db, owner);
    },
  };
  const S_ODD: ProjectionDefinition = {
    ...S,
    derive: (db, owner) => ({
      ...S.derive(db, owner),
      skips: marked(db, owner.id, "?") ? [{ reason: "invalid_path", projectId: "proj" }] : [],
    }),
  };
  const ALL = [F_BAD, S_ODD, P];

  /** What a build from the facts would hold, the bad items left out of F as its derive leaves them out. */
  function expected(db: DatabaseSync) {
    const facts = rebuilt(db);
    const cites = facts.cites.filter((row) => !marked(db, String(row.src), "!"));
    const counted = new Map<string, { refs: number; total: number }>();
    for (const row of cites) {
      const entry = counted.get(String(row.dst)) ?? { refs: 0, total: 0 };
      counted.set(String(row.dst), { refs: entry.refs + 1, total: entry.total + Number(row.weight) });
    }
    const cited = [...counted].map(([dst, entry]) => ({ dst, ...entry })).sort((a, b) => (a.dst < b.dst ? -1 : 1));
    return { cites, cited, labels: facts.labels };
  }

  /** The skips a build would record: of the items that exist now. */
  function expectedSkips(db: DatabaseSync, name: string): string[] {
    const [mark, reason] = name === "f" ? ["!", "derive_failed"] : ["?", "invalid_path"];
    return all<{ id: string }>(db, "SELECT id FROM toy_items WHERE instr(note, ?) > 0 ORDER BY id", mark!).map(
      (row) => `${name}:toy_item:${row.id}:${reason}`,
    );
  }

  const skipsOf = (db: DatabaseSync, name: string): string[] =>
    all(db, "SELECT * FROM projection_skips WHERE name = ? ORDER BY entity_type, entity_id, reason", name).map(
      (row) => `${row.name}:${row.entity_type}:${row.entity_id}:${row.reason}`,
    );

  /**
   * After every step, for a projection built at the present code version and each item: its rows and its skips are what a
   * build would give, or a queue row above the checkpoint or a walk of the item's group will bring them there.
   */
  function invariant(db: DatabaseSync, projection: ProjectionDefinition, at: string): void {
    const state = db
      .prepare("SELECT version, last_revision FROM projection_state WHERE name = ?")
      .get(projection.name) as { version: number; last_revision: number } | undefined;
    const walks = all(
      db,
      "SELECT entity_type, entity_id, position FROM projection_walks WHERE name = ?",
      projection.name,
    );
    if (
      projection.name === "p" ||
      state?.version !== projection.version ||
      walks.some((walk) => walk.entity_type === "")
    )
      return;
    const above = new Set(
      all(
        db,
        "SELECT entity_type || ':' || entity_id AS k FROM record_changes WHERE revision > ?",
        state.last_revision,
      ).map((row) => row.k),
    );
    const wanted = expected(db);
    const wantedSkips = expectedSkips(db, projection.name);
    const kept = stored(db);
    const keptSkips = skipsOf(db, projection.name);
    for (let n = 0; n < 8; n += 1) {
      const id = `i${n}`;
      const owned = (rows: Array<Record<string, unknown>>, column: string) => rows.filter((row) => row[column] === id);
      const [want, have] =
        projection.name === "f"
          ? [owned(wanted.cites, "src"), owned(kept.cites, "src")]
          : [owned(wanted.labels, "item"), owned(kept.labels, "item")];
      const skipped = (rows: string[]) => rows.filter((row) => row.includes(`:${id}:`));
      const same = JSON.stringify([want, skipped(wantedSkips)]) === JSON.stringify([have, skipped(keptSkips)]);
      if (same || above.has(`toy_item:${id}`)) continue;
      const group = (
        db.prepare("SELECT group_id FROM toy_items WHERE id = ?").get(id) as { group_id: string | null } | undefined
      )?.group_id;
      const walked =
        projection.name === "s" &&
        (above.has(`toy_group_label:${group}`) ||
          walks.some((walk) => walk.entity_id === group && (walk.position === null || id > String(walk.position))));
      expect(walked, `${at}: ${projection.name} ${id} has ${JSON.stringify([have, skipped(keptSkips)])}`).toBe(true);
    }
    if (projection.name === "f") {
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

  function history(seedValue: number): void {
    const pick = random(seedValue);
    const db = toy();
    const item = () => `i${pick(8)}`;
    const group = () => `g${pick(3)}`;
    const other = () => `i${pick(4)}`;
    // The code version each projection is run at; a later step may raise it, as a new build of the program does.
    const versions = new Map(ALL.map((projection) => [projection.name, 1]));
    const at = (projection: ProjectionDefinition) => ({ ...projection, version: versions.get(projection.name)! });
    for (let n = 0; n < 3; n += 1) addGroup(db, `g${n}`, "a");
    let time = 0;
    let serial = 0;
    for (let step = 0; step < 220; step += 1) {
      const where = `seed ${seedValue} step ${step}`;
      const action = pick(28);
      const projection = ALL[pick(ALL.length)]!;
      if (action === 0) {
        const into = group();
        const exists = db.prepare("SELECT 1 FROM toy_groups WHERE id = ?").get(into) !== undefined;
        addItem(db, item(), exists && pick(3) !== 0 ? into : null);
      } else if (action === 1) run(db, "DELETE FROM toy_items WHERE id = ?", item());
      else if (action === 2)
        run(db, "UPDATE toy_items SET note = ? WHERE id = ?", ["", "!", "?", "."][pick(4)]!, item());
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
      else if (action >= 10 && action <= 19) {
        const current = at(projection);
        const work = pick(3) === 0 ? "walk" : "changes";
        const used = pick(12) === 0 ? failing(current, item()) : current;
        const options = {
          maxEntities: 1 + pick(3),
          ...(pick(4) === 0 ? { budgetMs: 1, now: () => time++ } : {}),
        };
        try {
          runProjectionSlice(db, used, work, options);
        } catch (error) {
          expect(String(error)).toContain("planted");
        }
      } else if (action === 20) addLink(db, `k${serial++}`, item(), other(), 1 + pick(3), ["a", "b"][pick(2)]!);
      else if (action === 21) run(db, "DELETE FROM toy_links WHERE rowid = (SELECT MIN(rowid) FROM toy_links)");
      else if (action === 22) {
        const change = pick(2) === 0 ? "weight = weight + 1" : "label = label || '.'";
        run(db, `UPDATE toy_links SET ${change} WHERE item = ?`, item());
      } else if (action === 23) {
        if (pick(2) === 0) run(db, "UPDATE toy_links SET other = ? WHERE item = ?", other(), item());
        else run(db, "UPDATE toy_links SET item = ? WHERE other = ?", item(), other());
      } else if (action === 24 && pick(3) === 0) reset(db, at(projection));
      else if (action === 25 && pick(3) === 0) versions.set(projection.name, versions.get(projection.name)! + 1);
      else if (action === 26 && versions.get(projection.name)! > 1) {
        // A process of the previous build is still sweeping.
        runProjectionSlice(db, { ...projection, version: versions.get(projection.name)! - 1 }, "changes", {
          maxEntities: 1,
        });
      }
      for (const each of ALL) invariant(db, at(each), where);
    }
    for (const each of ALL) settle(db, at(each), 3);
    // A current projection may stand before rows of other types, which holds the reclaim bound: push each to the end.
    for (let i = 0; i < 200; i += 1) for (const each of ALL) slice(db, at(each), "changes", 3);
    const wanted = expected(db);
    expect(stored(db), `seed ${seedValue}`).toEqual(wanted);
    expect(linked(db), `seed ${seedValue} links`).toEqual(relinked(db));
    for (const each of ALL) {
      expect(skipsOf(db, each.name), `seed ${seedValue} skips`).toEqual(each === P ? [] : expectedSkips(db, each.name));
    }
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

describe("projector: cases a mutant passed", () => {
  it("a row whose second value column alone changed is rewritten", () => {
    const db = toy();
    db.exec("CREATE TABLE toy_pairs (id TEXT PRIMARY KEY, first TEXT NOT NULL, second TEXT NOT NULL) WITHOUT ROWID");
    const Q: ProjectionDefinition = {
      ...OTHERS,
      name: "q",
      entityTypes: ["toy_item"],
      tables: ["toy_pairs"],
      sourceKeys: { toy_item: ["id"] },
      derive: (d, { id }) => ({
        rows: { toy_pairs: all(d, "SELECT id, 'same' AS first, note AS second FROM toy_items WHERE id = ?", id) },
      }),
    };
    seed(db, Q);
    addItem(db, "a");
    slice(db, Q);
    run(db, "UPDATE toy_items SET note = 'changed' WHERE id = 'a'");
    slice(db, Q);
    expect(all(db, "SELECT second FROM toy_pairs")).toEqual([{ second: "changed" }]);
  });

  it("a projection stored at a higher version is not written, and deleted queue rows are still reclaimed", () => {
    const db = toy();
    seed(db, { ...F, version: 2 });
    addItem(db, "a");
    run(db, "DELETE FROM toy_items WHERE id = 'a'");
    // The higher version holds the bound at its checkpoint; moving it is what that build would do.
    run(db, "UPDATE projection_state SET last_revision = ?", revisionOf(db));
    slice(db, F);
    expect(queue(db)).toEqual([]);
    expect(all(db, "SELECT version FROM projection_state")).toEqual([{ version: 2 }]);
  });

  it("two owners of a row, one end's derive throwing: the rows are a subset of a rebuild and read as incomplete", () => {
    const db = toy();
    const BAD: ProjectionDefinition = {
      ...P,
      derive: (d, owner) => {
        if (owner.type === "toy_item") throw new Error("bad item");
        return P.derive(d, owner);
      },
    };
    seed(db, BAD);
    addItem(db, "a");
    run(db, "INSERT INTO toy_others (id) VALUES ('o')");
    addLink(db, "k", "a", "o");
    const check = () => {
      settle(db, BAD);
      const wanted = relinked(db).ends.map((row) => JSON.stringify(row));
      for (const row of linked(db).ends) expect(wanted).toContain(JSON.stringify(row));
      // A skip with no project: a reader of any project must call itself incomplete.
      expect(all(db, "SELECT reason, project_id FROM projection_skips WHERE entity_type = 'toy_item'")).toEqual([
        { reason: "derive_failed", project_id: null },
      ]);
    };
    check();
    for (const statement of ["UPDATE toy_items SET note = 'x'", "UPDATE toy_others SET note = 'x'"]) {
      run(db, statement);
      check();
    }
    reset(db, BAD);
    check();
  });

  it("a deletion that finds a count of one projection wrong finishes the next one with keys of its own only", () => {
    // The first leaves a key to its own `finish` for the row of `a`, then finds its counts wrong for that of `b`.
    const WRONG: ProjectionDefinition = {
      ...F,
      onDifference: (_db, table, removed) => {
        if (removed.some(({ src }) => src === "b")) throw new KeptCountError("toy_cited", table);
        return ["left by f"];
      },
      finish: () => {},
    };
    const finished: string[] = [];
    const NEXT: ProjectionDefinition = {
      ...S,
      onDifference: (_db, _table, removed) => removed.map(({ item }) => String(item)),
      finish: (_db, keys) => void finished.push(...keys),
    };
    const db = toy(F, S);
    addGroup(db, "g", "label");
    for (const id of ["a", "b"]) {
      addItem(db, id, "g");
      addRef(db, `ref-${id}`, id, "x");
    }
    settle(db, F);
    settle(db, S);
    runImmediateTransaction(db, () => {
      for (const id of ["a", "b"]) run(db, "DELETE FROM toy_items WHERE id = ?", id);
      applyDeletions(db, [WRONG, NEXT]);
    });
    expect(finished).toEqual(["a", "b"]);
    expect(stored(db)).toEqual({ cites: [], cited: [], labels: [] });
    expect(all(db, "SELECT name FROM projection_state")).toEqual([{ name: "s" }]);
  });
});
