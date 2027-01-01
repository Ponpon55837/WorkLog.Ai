import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Completeness } from "../../packages/core/src/index.js";
import {
  resetProjection,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import {
  catchUpForRead,
  hasCaughtUp,
  passingAnswerCounts,
  projectionReadState,
} from "../../packages/storage/src/projector/read-gate.js";
import { DatabaseSchemaChangedError } from "../../packages/storage/src/schema-write-gate.js";
import {
  runImmediateTransaction,
  runReadTransaction,
  setImmediateTransactionGate,
} from "../../packages/storage/src/sqlite-transaction.js";
import { observeReads } from "../helpers/observe-reads.js";
import { addGroup, addItem, addRef, all, F, openToy, run, S, seed } from "../helpers/projector-toy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const open: DatabaseSync[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function keep(db: DatabaseSync): DatabaseSync {
  open.push(db);
  return db;
}

/** A database with state rows for the projections; `second` is another connection to the same file. */
function toy(...projections: ProjectionDefinition[]) {
  const directory = makeTemporaryDirectory("read-gate-");
  directories.push(directory);
  const path = join(directory, "toy.sqlite");
  const db = keep(openToy(path));
  for (const projection of projections) seed(db, projection);
  return { db, path, second: () => keep(new DatabaseSync(path)) };
}

function write(db: DatabaseSync, count: number, from = 0): void {
  for (let i = from; i < from + count; i += 1) {
    addItem(db, `i${i}`);
    addRef(db, `r${i}`, `i${i}`, "x");
  }
}

const whole = (projections: readonly ProjectionDefinition[]) => projections.map((projection) => ({ projection }));

const state = (db: DatabaseSync, projections: ProjectionDefinition[], projects: string[] = ["mine"]) =>
  runReadTransaction(db, () => projectionReadState(db, whole(projections), projects));

const pending = (projection: string, reason: string) => ({ state: "pending", projection, reason });

const catchUp = (db: DatabaseSync, projections: ProjectionDefinition[], now?: () => number) =>
  catchUpForRead(db, whole(projections), { readOnly: false, ...(now ? { now } : {}) });

const stateRows = (db: DatabaseSync) => all(db, "SELECT name, version FROM projection_state ORDER BY name");

function skip(db: DatabaseSync, project: string | null): void {
  run(db, "DELETE FROM projection_skips");
  run(
    db,
    "INSERT INTO projection_skips (name, entity_type, entity_id, reason, project_id) VALUES ('f', 'toy_item', 'a', 'oversized', ?)",
    project,
  );
}

/** F with a `derive` that costs `cost` of a made-up clock. */
function timed(cost: number) {
  const clock = { at: 0, derived: 0 };
  const projection: ProjectionDefinition = {
    ...F,
    derive: (db, owner) => {
      clock.at += cost;
      clock.derived += 1;
      return F.derive(db, owner);
    },
  };
  return { clock, projection };
}

describe("projectionReadState", () => {
  it("answers each of the five states", () => {
    const { db } = toy(F);
    expect(state(db, [F])).toEqual({ readable: true, completeness: { state: "complete" } });
    write(db, 1);
    expect(state(db, [F])).toEqual({ readable: true, completeness: pending("f", "behind") });
    catchUp(db, [F]);
    skip(db, "mine");
    expect(state(db, [F])).toEqual({ readable: true, completeness: pending("f", "skipped") });
    expect(state(db, [{ ...F, version: 2 }])).toEqual({ readable: false, completeness: pending("f", "rebuilding") });
    expect(state(db, [{ ...F, version: 0 }])).toEqual({ readable: false, completeness: pending("f", "newer_version") });
    run(db, "DELETE FROM projection_state");
    expect(state(db, [F])).toEqual({ readable: false, completeness: pending("f", "rebuilding") });
  });

  it("counts a skip of a project asked about or of no known project, and no other", () => {
    const { db } = toy(F);
    skip(db, "theirs");
    expect(state(db, [F]).completeness).toEqual({ state: "complete" });
    expect(state(db, [F], ["mine", "theirs"]).completeness).toEqual(pending("f", "skipped"));
    skip(db, null);
    expect(state(db, [F]).completeness).toEqual(pending("f", "skipped"));
    expect(state(db, [F], []).completeness).toEqual(pending("f", "skipped"));
  });

  it("reads a group walk as behind and the walk over all owners as unreadable", () => {
    const { db } = toy(F);
    run(db, "INSERT INTO projection_walks (name, entity_type, entity_id) VALUES ('f', 'toy_group_label', 'g')");
    expect(state(db, [F])).toEqual({ readable: true, completeness: pending("f", "behind") });
    run(db, "INSERT INTO projection_walks (name, entity_type, entity_id) VALUES ('f', '', '')");
    expect(state(db, [F])).toEqual({ readable: false, completeness: pending("f", "rebuilding") });
  });

  it("answers for several projections with the most severe of them, then the others", () => {
    const { db } = toy(F, S);
    skip(db, "mine");
    addGroup(db, "g", "one");
    run(db, "UPDATE toy_groups SET label = 'two' WHERE id = 'g'");
    const also = (projection: string, reason: string) => ({ alsoPending: [{ projection, reason }] });
    expect(state(db, [F, S]).completeness).toEqual({ ...pending("s", "behind"), ...also("f", "skipped") });
    expect(state(db, [F, { ...S, version: 2 }])).toEqual({
      readable: false,
      completeness: { ...pending("s", "rebuilding"), ...also("f", "skipped") },
    });
    expect(
      state(db, [
        { ...F, version: 0 },
        { ...S, version: 2 },
      ]).completeness,
    ).toEqual({ ...pending("f", "newer_version"), ...also("s", "rebuilding") });
  });

  it("refuses to be asked outside a transaction", () => {
    const { db } = toy(F);
    expect(() => projectionReadState(db, whole([F]), [])).toThrow("in the transaction");
  });

  it("stays true of the rows read after it when another connection commits in between", () => {
    const { db, second } = toy(F);
    write(db, 1);
    catchUp(db, [F]);
    const other = second();
    const read = runReadTransaction(db, () => {
      const answer = projectionReadState(db, whole([F]), []);
      write(other, 1, 1);
      return {
        answer,
        stored: all(db, "SELECT src, dst FROM toy_cites ORDER BY src"),
        facts: all(db, "SELECT src, dst FROM toy_refs ORDER BY src"),
      };
    });
    expect(read.answer.completeness).toEqual({ state: "complete" });
    expect(read.stored).toEqual(read.facts);
    expect(state(db, [F]).completeness).toEqual(pending("f", "behind"));
  });
});

describe("answers to ask again", () => {
  it("counts per projection and connection the answers that were behind or being built, and no others", () => {
    const { db, second } = toy(F, S);
    state(db, [F, S]);
    skip(db, "mine");
    state(db, [F]);
    state(db, [{ ...F, version: 0 }]);
    expect(passingAnswerCounts(db).size).toBe(0);

    write(db, 1);
    state(db, [F, S]);
    state(db, [F]);
    const rebuilt = { ...F, version: 2 };
    state(db, [rebuilt]);
    expect([F, S, rebuilt].map((projection) => passingAnswerCounts(db).get(projection))).toEqual([2, 1, 1]);
    expect(passingAnswerCounts(second()).size).toBe(0);
  });

  it("has caught up unless the reason passes by itself", () => {
    const { db } = toy(F);
    expect(hasCaughtUp(db, F)).toBe(true);
    write(db, 1);
    expect(hasCaughtUp(db, F)).toBe(false);
    catchUp(db, [F]);
    skip(db, "mine");
    expect(hasCaughtUp(db, F)).toBe(true);
    expect(hasCaughtUp(db, { ...F, version: 2 })).toBe(false);
    expect(hasCaughtUp(db, { ...F, version: 0 })).toBe(true);
    run(db, "DELETE FROM projection_state");
    expect(hasCaughtUp(db, F)).toBe(false);
  });

  it("counts without a statement and looks with one", () => {
    const { db } = toy(F);
    write(db, 1);
    state(db, [F]);
    expect(observeReads(db, () => passingAnswerCounts(db)).reads).toHaveLength(0);
    expect(observeReads(db, () => hasCaughtUp(db, F)).reads).toHaveLength(1);
  });
});

describe("catchUpForRead", () => {
  it("applies the queued changes of the projections that are behind", () => {
    const { db } = toy(F, S);
    addGroup(db, "g", "one");
    addItem(db, "a", "g");
    addRef(db, "r", "a", "x");
    catchUp(db, [F, S]);
    expect(state(db, [F, S]).completeness).toEqual({ state: "complete" });
  });

  it("returns at once while another connection holds the write lock", () => {
    const { db, second } = toy(F);
    write(db, 1);
    db.exec("PRAGMA busy_timeout = 5000");
    const other = second();
    other.exec("BEGIN IMMEDIATE");
    const started = performance.now();
    catchUp(db, [F]);
    // Half of the wait it would take if it asked for the lock with the connection's own timeout.
    expect(performance.now() - started).toBeLessThan(2_500);
    other.exec("ROLLBACK");
    expect(state(db, [F]).completeness).toEqual(pending("f", "behind"));
    expect(db.prepare("PRAGMA busy_timeout").get()).toMatchObject({ timeout: 5000 });
  });

  it("puts the connection's wait back", () => {
    const { db } = toy(F);
    write(db, 1);
    db.exec("PRAGMA busy_timeout = 1234");
    catchUp(db, [F]);
    expect(db.prepare("PRAGMA busy_timeout").get()).toMatchObject({ timeout: 1234 });
  });

  it("stops at the sweep's slice budget, one owner past it at most", () => {
    const { clock, projection } = timed(12);
    const { db } = toy(projection);
    write(db, 100);
    catchUp(db, [projection], () => clock.at);
    expect(clock.derived).toBe(5);
    expect(state(db, [projection]).completeness).toEqual(pending("f", "behind"));
  });

  it("shares the budget among slices and projections", () => {
    const { clock, projection } = timed(0.08);
    const { db } = toy(projection, S);
    write(db, 1000);
    catchUp(db, [projection, S], () => clock.at);
    expect(clock.derived).toBeGreaterThan(500);
    expect(clock.derived).toBeLessThanOrEqual(626);
    expect(state(db, [S]).completeness).toEqual(pending("s", "behind"));
  });

  it.each([
    ["gone", "DELETE FROM projection_state"],
    ["at a lower version", "UPDATE projection_state SET version = 0"],
    ["building", "INSERT INTO projection_walks (name, entity_type, entity_id) VALUES ('f', '', '')"],
  ])("begins no build when the state is %s by the time of the slice", (_name, change) => {
    const { clock, projection } = timed(1);
    const { db, second } = toy(projection);
    write(db, 1);
    const other = second();
    let calls = 0;
    let changed: unknown;
    catchUp(db, [projection], () => {
      // The second look at the clock is between the reader's check and its slice.
      if (++calls === 2) {
        run(other, change);
        changed = [stateRows(other), all(other, "SELECT * FROM projection_walks")];
      }
      return 0;
    });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect([stateRows(db), all(db, "SELECT * FROM projection_walks")]).toEqual(changed);
    expect(clock.derived).toBe(0);
  });

  it("begins no build of a projection it cannot read", () => {
    const { db } = toy();
    write(db, 1);
    catchUp(db, [F]);
    expect(stateRows(db)).toEqual([]);
  });

  it("takes a group walk once no change is queued", () => {
    const { db } = toy(S);
    run(db, "INSERT INTO projection_walks (name, entity_type, entity_id) VALUES ('s', 'toy_group_label', 'g')");
    expect(state(db, [S]).completeness).toEqual(pending("s", "behind"));
    catchUp(db, [S]);
    expect(state(db, [S]).completeness).toEqual({ state: "complete" });
  });

  it("throws inside a read or a write transaction, where no snapshot could show what it did", () => {
    const { db, path } = toy(F);
    write(db, 1);
    expect(() => runReadTransaction(db, () => catchUp(db, [F]))).toThrow("before the transaction");
    expect(() => runImmediateTransaction(db, () => catchUp(db, [F]))).toThrow("before the transaction");
    expect(state(db, [F]).completeness).toEqual(pending("f", "behind"));
    const reader = keep(new DatabaseSync(path, { readOnly: true }));
    expect(() =>
      runReadTransaction(reader, () => catchUpForRead(reader, whole([F]), { readOnly: true })),
    ).not.toThrow();
  });

  it("does nothing on a read-only connection", () => {
    const { db, path } = toy(F);
    write(db, 1);
    const reader = keep(new DatabaseSync(path, { readOnly: true }));
    catchUpForRead(reader, whole([F]), { readOnly: true });
    expect(state(reader, [F]).completeness).toEqual(pending("f", "behind"));
  });

  it("leaves a newer schema to the read and throws any other error", () => {
    const { db } = toy(F);
    write(db, 1);
    setImmediateTransactionGate(db, () => {
      throw new DatabaseSchemaChangedError();
    });
    catchUp(db, [F]);
    expect(state(db, [F]).completeness).toEqual(pending("f", "behind"));
    setImmediateTransactionGate(db, () => {
      throw new Error("disk");
    });
    expect(() => catchUp(db, [F])).toThrow("disk");
  });
});

describe("a random history", () => {
  const PROJECTS = ["p0", "p1", "p2"];

  /** F that passes over an item marked bad under its group (the toy's project), and one marked lost under no project. */
  const skipping = (version: number): ProjectionDefinition => ({
    ...F,
    version,
    derive: (db, owner) => {
      const item = db.prepare("SELECT group_id, note FROM toy_items WHERE id = ?").get(owner.id) as
        { group_id: string | null; note: string } | undefined;
      return item && item.note !== ""
        ? {
            rows: { toy_cites: [] },
            skips: [{ reason: "invalid_json", projectId: item.note === "lost" ? null : item.group_id }],
          }
        : F.derive(db, owner);
    },
  });

  it("never reports complete over rows that differ from a rebuild", () => {
    const db = keep(openToy());
    let seedValue = 20261224;
    const random = (n: number): number => {
      seedValue = (Math.imul(seedValue, 1664525) + 1013904223) >>> 0;
      return Math.floor((seedValue / 2 ** 32) * n);
    };
    const item = () => `i${random(12)}`;
    const project = () => PROJECTS[random(PROJECTS.length)]!;
    for (const id of PROJECTS) addGroup(db, id, "l");
    const builds = [skipping(1), skipping(2)];
    const seen: Record<string, number> = {};
    const note = (value: Completeness) => {
      const kind = value.state === "pending" ? value.reason : value.state;
      seen[kind] = (seen[kind] ?? 0) + 1;
    };
    const writes = [
      () => addItem(db, item(), random(5) === 0 ? null : project()),
      () => {
        const src = item();
        addItem(db, src, project());
        addRef(db, `r${random(40)}`, src, item(), 1 + random(3));
      },
      () => run(db, "DELETE FROM toy_refs WHERE id = ?", `r${random(40)}`),
      () => run(db, "DELETE FROM toy_items WHERE id = ?", item()),
      () => run(db, "UPDATE toy_items SET group_id = ? WHERE id = ?", project(), item()),
      () => run(db, "UPDATE toy_items SET note = ? WHERE id = ?", ["bad", "lost", "", "", "", ""][random(6)]!, item()),
      () => run(db, "UPDATE toy_groups SET label = ? WHERE id = ?", `l${random(9)}`, project()),
    ];
    let current = builds[0]!;
    for (let step = 0; step < 6000; step += 1) {
      const kind = random(100);
      if (kind < 35) writes[random(writes.length)]!();
      else if (kind < 65) {
        const projection = random(2) ? current : S;
        runProjectionSlice(db, projection, random(2) ? "changes" : "walk", { maxEntities: 1 + random(20) });
      } else if (kind < 98) catchUp(db, [current, S]);
      else if (random(3) === 0) runImmediateTransaction(db, () => resetProjection(db, random(2) ? current : S));
      else if (random(2)) {
        current = builds[random(2)]!;
        if (random(2)) runImmediateTransaction(db, () => resetProjection(db, current));
      } else run(db, "UPDATE toy_items SET note = '' WHERE note <> '' AND id = ?", item());

      const reader = random(8) === 0 ? builds[random(2)]! : current;
      const scope = PROJECTS.filter(() => random(2) === 0);
      runReadTransaction(db, () => {
        const answer = projectionReadState(db, whole([reader, S]), scope);
        note(answer.completeness);
        if (answer.completeness.state !== "complete") return;
        const within = `SELECT id FROM toy_items WHERE group_id IN (SELECT value FROM json_each(?))`;
        const ids = JSON.stringify(scope);
        expect(
          all(db, `SELECT src, dst, weight FROM toy_cites WHERE src IN (${within}) ORDER BY src, dst`, ids),
          `step ${step}`,
        ).toEqual(
          all(
            db,
            `SELECT src, dst, SUM(weight) AS weight FROM toy_refs WHERE src IN (${within})
             GROUP BY src, dst ORDER BY src, dst`,
            ids,
          ),
        );
        expect(all(db, "SELECT item, label FROM toy_labels ORDER BY item"), `step ${step}`).toEqual(
          all(db, "SELECT i.id AS item, g.label FROM toy_items i JOIN toy_groups g ON g.id = i.group_id ORDER BY i.id"),
        );
      });
    }
    for (const kind of ["complete", "behind", "skipped", "rebuilding", "newer_version"]) {
      expect(seen[kind] ?? 0, `${kind} ${JSON.stringify(seen)}`).toBeGreaterThan(100);
    }
  });
});
