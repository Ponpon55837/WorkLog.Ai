import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  cursorForRow,
  finishKeyset,
  keyBoundsSql,
  mergeInKeyOrder,
  mergedInKeyOrder,
  planKeyset,
  runKeyset,
  runKeysetMerged,
  type KeyColumnSql,
  type KeyRange,
  type KeysetColumn,
  type KeysetPlan,
  type KeysetSpec,
} from "../../packages/storage/src/query/keyset.js";
import { intersectInstants } from "../../packages/storage/src/query/calendar-range.js";
import { cursorSchema } from "../../packages/schema/src/index.js";
import {
  CURSOR_MAX_LENGTH,
  KEYSET_CURSOR_SHAPES,
  cursorLength,
  type CursorValueKind,
} from "../../packages/core/src/keyset-cursor.js";
import { expectBoundedPlan } from "../helpers/query-plan.js";

interface Row {
  id: string;
  project_id: string;
  completed_at: string;
  position: number;
  seq: number;
}

const SCOPE = { databaseId: "db-one" };
const FILTER = { projectId: "p1" };
const QUERY = { filter: FILTER };

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const completedAt: KeysetColumn<Row> = {
  sql: "completed_at",
  direction: "desc",
  kind: "timestamp",
  read: (row) => row.completed_at,
};
/** The unique tail of every key: an integer stamp, as `walk_seq` is in the real lists. */
const seqColumn: KeysetColumn<Row> = { sql: "seq", direction: "desc", kind: "integer", read: (row) => row.seq };
const positionAsc: KeysetColumn<Row> = {
  sql: "position",
  direction: "asc",
  kind: "integer",
  read: (row) => row.position,
};

function makeSpec(overrides: Partial<KeysetSpec<Row>> = {}): KeysetSpec<Row> {
  return {
    class: "display",
    name: "toy.by_completed",
    version: 1,
    columns: [completedAt, seqColumn],
    defaultLimit: 10,
    maxLimit: 100,
    ...overrides,
  };
}

function setup(rowCount = 1000, tieEvery = 5) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`
    CREATE TABLE change_revisions (database_id TEXT NOT NULL);
    INSERT INTO change_revisions VALUES ('db-one');
    CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, completed_at TEXT NOT NULL, position INTEGER NOT NULL, seq INTEGER NOT NULL UNIQUE);
    CREATE INDEX idx_sessions_project_completed ON sessions(project_id, completed_at DESC, seq DESC);
  `);
  const insert = db.prepare(
    "INSERT INTO sessions (id, project_id, completed_at, position, seq) VALUES (?, ?, ?, ?, ?)",
  );
  for (let index = 0; index < rowCount; index += 1) {
    const slot = Math.floor(index / tieEvery);
    const stamp = `2026-01-01T00:${String(Math.floor(slot / 60) % 60).padStart(2, "0")}:${String(slot % 60).padStart(2, "0")}.000Z`;
    insert.run(`s${String(index).padStart(5, "0")}`, "p1", stamp, index % 3, index);
  }
  return db;
}

function build(plan: KeysetPlan) {
  return {
    sql: `SELECT id, project_id, completed_at, position, seq FROM sessions WHERE project_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
    parameters: ["p1", ...plan.whereParameters],
  };
}

function walk(db: DatabaseSync, spec: KeysetSpec<Row>, limit: number, between?: (page: number) => void): Row[] {
  const seen: Row[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5000; page += 1) {
    const result = runKeyset<Row>(db, spec, { cursor, limit, filter: FILTER }, build);
    if ("outcome" in result) throw new Error(`refused: ${result.reason}`);
    seen.push(...result.items);
    if (result.completeness.state === "complete") return seen;
    if (!("nextCursor" in result.completeness)) throw new Error("partial without cursor");
    cursor = result.completeness.nextCursor;
    between?.(page);
  }
  throw new Error("did not finish");
}

describe("keyset helper", () => {
  it.each([1, 7, 100])("walks every row exactly once in unpaged order with pages of %i", (pageSize) => {
    const db = setup(1000);
    const expected = db.prepare("SELECT id FROM sessions ORDER BY completed_at DESC, seq DESC").all() as {
      id: string;
    }[];
    const spec = makeSpec({ maxLimit: 1000 });
    const rows = walk(db, spec, pageSize);
    expect(rows.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(new Set(rows.map((row) => row.id)).size).toBe(1000);
  });

  it("merges partitions lazily: a page plus one head per partition, every iterator closed", () => {
    const pulled: number[] = [];
    const closed: number[] = [];
    const partition = (index: number, values: number[]): Iterator<number> => {
      let position = 0;
      return {
        next: () => {
          if (position >= values.length) return { done: true, value: undefined };
          pulled.push(index);
          return { done: false, value: values[position++]! };
        },
        return: () => {
          closed.push(index);
          return { done: true, value: undefined };
        },
      };
    };
    const descending = (a: number, b: number) => b - a;
    const sources = [
      partition(0, [90, 80, 70, 60, 50]),
      partition(1, [85, 20, 10]),
      partition(2, []),
      partition(3, [95, 5]),
    ];
    expect(mergeInKeyOrder(sources, descending, 4)).toEqual([95, 90, 85, 80]);
    // Three heads, then one row after each of the first three taken (none after the last).
    expect(pulled).toHaveLength(3 + 3);
    expect(closed.sort()).toEqual([0, 1, 2, 3]);
    pulled.length = 0;
    closed.length = 0;
    expect(mergeInKeyOrder([partition(0, [3, 2]), partition(1, [1])], descending, 10)).toEqual([3, 2, 1]);
    expect(mergeInKeyOrder([partition(0, [3])], descending, 0)).toEqual([]);
    expect(closed.sort()).toEqual([0, 0, 1]);
  });

  it("pulls a partition's next row only when the consumer asks for the row after the one it took", () => {
    const pulled: number[] = [];
    const closed: number[] = [];
    const partition = (index: number, values: number[]): Iterator<number> => {
      let position = 0;
      return {
        next: () => {
          if (position >= values.length) return { done: true, value: undefined };
          pulled.push(index);
          return { done: false, value: values[position++]! };
        },
        return: () => {
          closed.push(index);
          return { done: true, value: undefined };
        },
      };
    };
    const descending = (a: number, b: number) => b - a;
    const sources = () => [partition(0, [90, 80, 70]), partition(1, [85, 20]), partition(2, [95, 5])];
    const merged = mergedInKeyOrder(sources(), descending);
    const taken: number[] = [];
    for (let next = merged.next(); !next.done; next = merged.next()) {
      taken.push(next.value);
      // Every head, then one row per row taken before this one.
      expect(pulled.length).toBeLessThanOrEqual(3 + taken.length - 1);
      if (taken.length === 3) break;
    }
    expect(taken).toEqual([95, 90, 85]);
    // Stopping early (the consumer's `return()`) closes every partition.
    merged.return();
    expect(closed.sort()).toEqual([0, 1, 2]);
    closed.length = 0;
    // A merge never started runs no `finally`: the first `limit` form closes its partitions itself.
    expect(mergeInKeyOrder(sources(), descending, 0)).toEqual([]);
    expect(closed.sort()).toEqual([0, 1, 2]);
  });

  it("does not skip or repeat rows tied on every non-unique column", () => {
    const db = setup(60, 60);
    const rows = walk(db, makeSpec(), 7);
    expect(new Set(rows.map((row) => row.completed_at)).size).toBe(1);
    expect(rows).toHaveLength(60);
    expect(new Set(rows.map((row) => row.id)).size).toBe(60);
  });

  it("cuts budget pages inside a group of equal times, each the longest prefix, joined in full key order", () => {
    const db = setup(60, 60);
    const expected = db.prepare("SELECT id FROM sessions ORDER BY completed_at DESC, seq DESC").all() as {
      id: string;
    }[];
    const budget = { capacity: 17, weigh: (row: Row) => 1 + (Number(row.id.slice(1)) % 7) };
    const pages: Row[][] = [];
    let cursor: string | undefined;
    do {
      const page = runKeyset<Row>(db, makeSpec({ maxLimit: 60 }), { cursor, limit: 60, filter: FILTER, budget }, build);
      if ("outcome" in page) throw new Error(`refused: ${page.reason}`);
      pages.push(page.items);
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor && pages.length <= 60);

    expect(pages.flat().map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(pages.slice(1).some((page, index) => page[0]!.completed_at === pages[index]!.at(-1)!.completed_at)).toBe(
      true,
    );
    for (const [index, page] of pages.slice(0, -1).entries()) {
      const used = page.reduce((sum, row) => sum + budget.weigh(row), 0);
      expect(used).toBeLessThanOrEqual(budget.capacity);
      expect(used + budget.weigh(pages[index + 1]![0]!)).toBeGreaterThan(budget.capacity);
    }
  });

  it("keeps rows present throughout exactly once while others are deleted and inserted", () => {
    const db = setup(200);
    const rows = walk(db, makeSpec(), 10, (page) => {
      if (page === 3) db.exec("DELETE FROM sessions WHERE id IN ('s00150', 's00010', 's00199')");
      if (page === 5) {
        db.exec(`INSERT INTO sessions VALUES ('s99999', 'p1', '2099-01-01T00:00:00.000Z', 0, 99999)`);
        db.exec(`INSERT INTO sessions VALUES ('s88888', 'p1', '2000-01-01T00:00:00.000Z', 0, 88888)`);
      }
    });
    const ids = rows.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let index = 0; index < 200; index += 1) {
      const id = `s${String(index).padStart(5, "0")}`;
      if (["s00150", "s00010", "s00199"].includes(id)) continue;
      expect(ids).toContain(id);
    }
  });

  it("pages completed_at DESC, position ASC, seq ASC across ties without gaps or repeats", () => {
    const db = setup(300, 7);
    const seqAsc: KeysetColumn<Row> = { ...seqColumn, direction: "asc" };
    const spec = makeSpec({ name: "toy.mixed", columns: [completedAt, positionAsc, seqAsc], maxLimit: 300 });
    const rows = walk(db, spec, 11);
    const expected = db.prepare("SELECT id FROM sessions ORDER BY completed_at DESC, position ASC, seq ASC").all() as {
      id: string;
    }[];
    expect(rows.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    // A tie group holds several positions, so the cursor must stop in the middle of one.
    const first = runKeyset<Row>(db, spec, { limit: 5, filter: FILTER }, build);
    if ("outcome" in first || !("nextCursor" in first.completeness)) throw new Error("expected a cursor");
    const second = planKeyset(spec, { cursor: first.completeness.nextCursor, filter: FILTER }, SCOPE);
    if ("outcome" in second) throw new Error("unexpected refusal");
    expect(second.whereSql).toContain(" OR ");
    expect(second.whereSql).toContain("position > ?");
    expect(second.whereSql).toContain("seq > ?");
    expect(second.whereSql).toContain("completed_at < ?");
  });

  it("emits the row-value form and a plan that seeks the cursor without a sort, for uniform directions", () => {
    const db = setup(500);
    const spec = makeSpec();
    const first = runKeyset<Row>(db, spec, { limit: 5, filter: FILTER }, build);
    if ("outcome" in first || !("nextCursor" in first.completeness)) throw new Error("expected a cursor");
    const plan = planKeyset(spec, { cursor: first.completeness.nextCursor, filter: FILTER, limit: 5 }, SCOPE);
    if ("outcome" in plan) throw new Error("unexpected refusal");
    expect(plan.whereSql).toBe("AND (completed_at, seq) < (?, ?)");
    const { sql, parameters } = build(plan);
    const call = { sql, parameters: [...parameters, plan.fetchLimit] };
    const index = /^idx_sessions_project_completed/;
    expectBoundedPlan(db, call, { index, columns: ["project_id", "completed_at", "seq"] });
  });

  it("refuses cursors that do not belong to the request", () => {
    const db = setup(50);
    const spec = makeSpec();
    const first = runKeyset<Row>(db, spec, { limit: 5, filter: FILTER }, build);
    if ("outcome" in first || !("nextCursor" in first.completeness)) throw new Error("expected a cursor");
    const cursor = first.completeness.nextCursor;
    const reason = (value: ReturnType<typeof planKeyset>) => ("outcome" in value ? value.reason : "accepted");
    expect(reason(planKeyset(spec, { cursor: "not a cursor!", filter: FILTER }, SCOPE))).toBe("malformed");
    expect(reason(planKeyset(spec, { cursor: "AAAA", filter: FILTER }, SCOPE))).toBe("malformed");
    expect(reason(planKeyset(spec, { cursor: "a".repeat(CURSOR_MAX_LENGTH + 1), filter: FILTER }, SCOPE))).toBe(
      "malformed",
    );
    expect(reason(planKeyset(makeSpec({ name: "toy.other" }), { cursor, filter: FILTER }, SCOPE))).toBe("other_query");
    expect(reason(planKeyset(makeSpec({ version: 2 }), { cursor, filter: FILTER }, SCOPE))).toBe("other_version");
    expect(reason(planKeyset(spec, { cursor, filter: { projectId: "p2" } }, SCOPE))).toBe("other_query");
    expect(reason(planKeyset(spec, { cursor, filter: FILTER }, { databaseId: "db-two" }))).toBe("other_database");
    expect(reason(planKeyset(spec, { cursor, filter: FILTER }, SCOPE))).toBe("accepted");
  });

  it("refuses a cursor whose value type does not fit the column kind", () => {
    // A cursor written with a timestamp first, read by a list whose first column is an integer.
    const written = makeSpec({ name: "toy.positions" });
    const reading = makeSpec({ name: "toy.positions", columns: [positionAsc, seqColumn] });
    const cursor = cursorForRow(
      written,
      { id: "s1", project_id: "p1", completed_at: "2026-01-01T00:00:00.000Z", position: 2, seq: 1 },
      QUERY,
      SCOPE,
    );
    const result = planKeyset(reading, { cursor, filter: FILTER }, SCOPE);
    expect("outcome" in result && result.reason).toBe("malformed");
  });

  it("clamps the limit and asks for one extra row", () => {
    const spec = makeSpec({ defaultLimit: 10, maxLimit: 50 });
    const limits = (limit: number | undefined) => {
      const plan = planKeyset(spec, { limit, filter: FILTER }, SCOPE);
      if ("outcome" in plan) throw new Error("unexpected refusal");
      return [plan.limit, plan.fetchLimit];
    };
    expect(limits(undefined)).toEqual([10, 11]);
    expect(limits(0)).toEqual([1, 2]);
    expect(limits(-5)).toEqual([1, 2]);
    expect(limits(7.9)).toEqual([7, 8]);
    expect(limits(5000)).toEqual([50, 51]);
    expect(limits(Number.NaN)).toEqual([10, 11]);
  });

  it("returns complete on the last page, including when exactly one page remains", () => {
    const db = setup(20);
    const exact = runKeyset<Row>(db, makeSpec(), { limit: 20, filter: FILTER }, build);
    if ("outcome" in exact) throw new Error("unexpected refusal");
    expect(exact.items).toHaveLength(20);
    expect(exact.completeness).toEqual({ state: "complete" });
    const partial = runKeyset<Row>(db, makeSpec(), { limit: 19, filter: FILTER }, build);
    if ("outcome" in partial) throw new Error("unexpected refusal");
    expect(partial.items).toHaveLength(19);
    expect(partial.completeness.state).toBe("partial");
    const rows = [{ id: "a", project_id: "p1", completed_at: "t", position: 0, seq: 0 }];
    const plan = planKeyset(makeSpec(), { filter: FILTER, limit: 3 }, SCOPE);
    if ("outcome" in plan) throw new Error("unexpected refusal");
    expect(finishKeyset(makeSpec(), plan, { items: rows }, { filter: FILTER }, SCOPE).completeness).toEqual({
      state: "complete",
    });
  });

  // Gate B3 (cursor half): a key time that is not a canonical instant is refused, so no page ends on a row whose cursor cannot be written.
  it("never puts text in a cursor", () => {
    const spec = makeSpec();
    const row = { id: "s1", project_id: "p1", completed_at: "2026-01-01T00:00:00.000Z", position: 0, seq: 1 };
    // A key time that is not a canonical instant is not a key value.
    expect(() => cursorForRow(spec, { ...row, completed_at: "Secret title" }, QUERY, SCOPE)).toThrow();
    const fine = cursorForRow(spec, row, { filter: { title: "Secret title" } }, SCOPE);
    expect(Buffer.from(fine, "base64url").toString("utf8")).not.toContain("Secret title");
  });

  it.each(Object.values(KEYSET_CURSOR_SHAPES))("bounds the cursor of $name by its shape", (shape) => {
    // The widest values of each kind: the longest safe integer and a canonical instant.
    const widest: Record<CursorValueKind, string | number> = {
      integer: Number.MIN_SAFE_INTEGER,
      timestamp: "9999-12-31T23:59:59.999Z",
    };
    const spec = {
      ...makeSpec({ name: shape.name, version: shape.version }),
      columns: shape.kinds.map((kind, index) => ({
        sql: `c${index}`,
        direction: "desc" as const,
        kind,
        read: () => widest[kind],
      })) as unknown as KeysetSpec<Row>["columns"],
    };
    const row = { id: "s1", project_id: "p1", completed_at: "t", position: 0, seq: 0 };
    const cursor = cursorForRow(spec, row, QUERY, SCOPE);
    expect(cursor.length).toBe(cursorLength(shape));
    expect(cursor.length).toBeLessThanOrEqual(CURSOR_MAX_LENGTH);
    expect(cursorSchema.safeParse(cursor).success).toBe(true);
  });

  it("takes a timestamp as text only", () => {
    const numeric = makeSpec({
      columns: [{ ...completedAt, read: () => 1_700_000_000_000 as unknown as string }, seqColumn],
    });
    expect(() =>
      cursorForRow(numeric, { id: "s1", project_id: "p1", completed_at: "t", position: 0, seq: 0 }, QUERY, SCOPE),
    ).toThrow();
  });

  it("does not read the database identity when the caller supplies the scope", () => {
    const db = setup(30);
    db.exec("DROP TABLE change_revisions");
    expect(() => runKeyset<Row>(db, makeSpec(), { limit: 5, filter: FILTER }, build)).toThrow();
    const page = runKeyset<Row>(db, makeSpec(), { limit: 5, filter: FILTER }, build, SCOPE);
    if ("outcome" in page) throw new Error("unexpected refusal");
    expect(page.items).toHaveLength(5);
  });

  // The identity binds a cursor, so it is read when a cursor is first checked or written: a first page that ends the
  // list reads it never, and a connection reads it at most once (I_id), however many pages follow.
  it.each(["runKeyset", "runKeysetMerged"] as const)(
    "%s reads the database identity only to check or write a cursor",
    (reader) => {
      const db = setup(30);
      let reads = 0;
      const counted = new Proxy(db, {
        get(target, key) {
          if (key === "prepare")
            return (sql: string) => {
              if (sql.includes("change_revisions")) reads += 1;
              return target.prepare(sql);
            };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      const page = (request: { cursor?: string; limit: number }) => {
        reads = 0;
        const result =
          reader === "runKeyset"
            ? runKeyset<Row>(counted, makeSpec(), { ...request, filter: FILTER }, build)
            : runKeysetMerged<Row, string>(counted, makeSpec(), { ...request, filter: FILTER }, ["p1"], (plan) =>
                build(plan),
              );
        if ("outcome" in result) throw new Error("unexpected refusal");
        return { reads, completeness: result.completeness };
      };
      expect(page({ limit: 30 })).toEqual({ reads: 0, completeness: { state: "complete" } });
      const first = page({ limit: 10 });
      expect(first.reads).toBe(1);
      if (!("nextCursor" in first.completeness)) throw new Error("partial without cursor");
      const middle = page({ cursor: first.completeness.nextCursor, limit: 10 });
      expect(middle.reads).toBe(0);
      if (!("nextCursor" in middle.completeness)) throw new Error("partial without cursor");
      expect(page({ cursor: middle.completeness.nextCursor, limit: 10 })).toEqual({
        reads: 0,
        completeness: { state: "complete" },
      });
    },
  );

  it("accepts its own cursors in the public input schema", () => {
    const cursor = cursorForRow(
      makeSpec(),
      { id: "s1", project_id: "p1", completed_at: "2026-01-01T00:00:00.000Z", position: 0, seq: 0 },
      QUERY,
      SCOPE,
    );
    expect(cursorSchema.safeParse(cursor).success).toBe(true);
    expect(cursorSchema.safeParse("").success).toBe(false);
    expect(cursorSchema.safeParse("a b").success).toBe(false);
    expect(cursorSchema.safeParse("a".repeat(CURSOR_MAX_LENGTH + 1)).success).toBe(false);
  });
});

describe("keyset range and cursor as one bound", () => {
  /** Instants of the toy table (ties of five) and values between and around them, for ranges and forged cursors. */
  function instants(db: DatabaseSync): string[] {
    const stored = (db.prepare("SELECT DISTINCT completed_at AS at FROM sessions").all() as { at: string }[]).map(
      (row) => row.at,
    );
    return [...stored, "2025-12-31T23:59:59.999Z", "2026-01-01T00:00:02.500Z", "2099-01-01T00:00:00.000Z"].sort();
  }

  /** A small deterministic generator, so a failure names the case it found. */
  function generator(seed: number) {
    let state = seed;
    return (bound: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % bound;
    };
  }

  /** The rows the separate conditions select: the range's scalar bounds and the cursor's row value, side by side. */
  function naiveIds(
    db: DatabaseSync,
    direction: "asc" | "desc",
    range: KeyRange,
    after: readonly (string | number)[] | undefined,
    constant?: number,
  ): string[] {
    const clauses = ["project_id = 'p1'"];
    const parameters: Array<string | number> = [];
    if (range.from !== undefined) (clauses.push("completed_at >= ?"), parameters.push(range.from));
    if (range.before !== undefined) (clauses.push("completed_at < ?"), parameters.push(range.before));
    const op = direction === "desc" ? "<" : ">";
    if (after !== undefined && constant === undefined) {
      clauses.push(`(completed_at, seq) ${op} (?, ?)`);
      parameters.push(...after);
    }
    if (after !== undefined && constant !== undefined) {
      clauses.push(`(completed_at, ${constant}, seq) ${op} (?, ?, ?)`);
      parameters.push(...after);
    }
    const order = direction.toUpperCase();
    return (
      db
        .prepare(`SELECT id FROM sessions WHERE ${clauses.join(" AND ")} ORDER BY completed_at ${order}, seq ${order}`)
        .all(...parameters) as { id: string }[]
    ).map((row) => row.id);
  }

  function mergedIds(
    db: DatabaseSync,
    columns: readonly [KeyColumnSql, ...KeyColumnSql[]],
    range: KeyRange,
    after: readonly (string | number)[] | undefined,
  ): string[] {
    const bounds = keyBoundsSql(columns, range, after);
    const order = columns[0].direction.toUpperCase();
    return (
      db
        .prepare(
          `SELECT id FROM sessions WHERE project_id = 'p1' ${bounds.sql} ORDER BY completed_at ${order}, seq ${order}`,
        )
        .all(...bounds.parameters) as { id: string }[]
    ).map((row) => row.id);
  }

  function randomCase(db: DatabaseSync, next: (bound: number) => number) {
    const times = instants(db);
    const pick = () => times[next(times.length)]!;
    // Open ends, empty and inverted ranges, and ends on stored instants all occur.
    const range: KeyRange = {
      ...(next(5) === 0 ? {} : { from: pick() }),
      ...(next(5) === 0 ? {} : { before: pick() }),
    };
    // Cursors at stored keys, at forged times outside the range, and with a seq past either end of a tie group.
    const after = next(6) === 0 ? undefined : [pick(), next(320) - 10];
    return { range, after };
  }

  it("selects exactly the rows of the separate range and cursor conditions, in both directions", () => {
    const db = setup(300, 5);
    const next = generator(7);
    for (const direction of ["desc", "asc"] as const) {
      const columns: [KeyColumnSql, KeyColumnSql] = [
        { sql: "completed_at", direction, kind: "timestamp" },
        { sql: "seq", direction, kind: "integer" },
      ];
      for (let trial = 0; trial < 600; trial += 1) {
        const { range, after } = randomCase(db, next);
        const label = JSON.stringify({ direction, range, after });
        expect(mergedIds(db, columns, range, after), label).toEqual(naiveIds(db, direction, range, after));
      }
    }
  });

  it("folds a source's constant key column (the timeline's rank) into the bound exactly", () => {
    const db = setup(300, 5);
    const next = generator(11);
    for (let trial = 0; trial < 600; trial += 1) {
      const rank = next(4);
      const columns: [KeyColumnSql, ...KeyColumnSql[]] = [
        { sql: "completed_at", direction: "desc", kind: "timestamp" },
        { constant: rank, direction: "desc", kind: "integer" },
        { sql: "seq", direction: "desc", kind: "integer" },
      ];
      const { range, after: base } = randomCase(db, next);
      const after = base === undefined ? undefined : [base[0]!, next(4), base[1]!];
      const label = JSON.stringify({ rank, range, after });
      expect(mergedIds(db, columns, range, after), label).toEqual(naiveIds(db, "desc", range, after, rank));
    }
  });

  it("writes one bound per side: the cursor inside the range replaces the range's near end, and the other way round", () => {
    const spec = makeSpec();
    const range = { from: "2026-01-01T00:00:00.000Z", before: "2026-01-01T00:01:00.000Z" };
    const row = (completed: string, seq: number): Row => ({
      id: "x",
      project_id: "p1",
      completed_at: completed,
      position: 0,
      seq,
    });
    const plan = (cursorRow?: Row) => {
      const cursor = cursorRow && cursorForRow(spec, cursorRow, { filter: FILTER, range }, SCOPE);
      const result = planKeyset(spec, { cursor, filter: FILTER, range }, SCOPE);
      if ("outcome" in result) throw new Error("unexpected refusal");
      return result;
    };
    expect(plan().whereSql).toBe("AND completed_at >= ? AND completed_at < ?");
    const inside = plan(row("2026-01-01T00:00:30.000Z", 7));
    expect(inside.whereSql).toBe("AND completed_at >= ? AND (completed_at, seq) < (?, ?)");
    expect(inside.whereParameters).toEqual([range.from, "2026-01-01T00:00:30.000Z", 7]);
    // A cursor at the range's end or past it (forged) is implied by the range: the range's end is the bound.
    for (const at of [range.before, "2027-01-01T00:00:00.000Z"])
      expect(plan(row(at, 7)).whereSql).toBe("AND completed_at >= ? AND completed_at < ?");
    const ascending = keyBoundsSql(
      [
        { sql: "a", direction: "asc", kind: "integer" },
        { sql: "b", direction: "asc", kind: "integer" },
      ],
      { from: 10, before: 40 },
      [25, 3],
    );
    expect(ascending.sql).toBe("AND (a, b) > (?, ?) AND a < ?");
    expect(ascending.parameters).toEqual([25, 3, 40]);
    const rank = (constant: number, cursorRank: number) =>
      keyBoundsSql(
        [
          { sql: "at", direction: "desc", kind: "timestamp" },
          { constant, direction: "desc", kind: "integer" },
          { sql: "walk", direction: "desc", kind: "integer" },
        ],
        { from: "2026-01-01T00:00:00.000Z" },
        ["2026-01-05T00:00:00.000Z", cursorRank, 5],
      ).sql;
    // Rows of a lower rank at the cursor's instant come after it; of a higher rank, before it; of its own rank, by walk.
    expect(rank(0, 2)).toBe("AND at >= ? AND at <= ?");
    expect(rank(3, 2)).toBe("AND at >= ? AND at < ?");
    expect(rank(2, 2)).toBe("AND at >= ? AND (at, walk) < (?, ?)");
  });

  it("bounds the index range by the cursor, not by the range end that it implies", () => {
    const db = setup(2000);
    const spec = makeSpec();
    const range = { from: "2026-01-01T00:00:00.000Z", before: "2026-01-02T00:00:00.000Z" };
    const deep = db
      .prepare("SELECT * FROM sessions ORDER BY completed_at DESC, seq DESC LIMIT 1 OFFSET 1000")
      .get() as unknown as Row;
    const plan = planKeyset(
      spec,
      { cursor: cursorForRow(spec, deep, { filter: FILTER, range }, SCOPE), filter: FILTER, range, limit: 5 },
      SCOPE,
    );
    if ("outcome" in plan) throw new Error("unexpected refusal");
    const { sql, parameters } = build(plan);
    const detail = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters, plan.fetchLimit) as { detail: string }[])
      .map((row) => row.detail)
      .join("\n");
    expect(detail).toMatch(/completed_at>\? AND \(completed_at,seq\)<\(\?,\?\)/);
  });

  it("compares only bound values of the column's kind, where the order in Node.js is SQLite's", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    const lower = (left: unknown, right: unknown) =>
      (db.prepare("SELECT ? < ? AS lower").get(left as never, right as never) as { lower: number }).lower === 1;
    // The red team's case: SQLite compares text by UTF-8 bytes (EF BF BF < F0 9F 98 80), JavaScript by UTF-16 code
    // units (FFFF > D83D), and every number before every text (JavaScript: 5 < "abc" is false).
    expect(lower("\uFFFF", "\u{1F600}")).toBe(true);
    expect("\uFFFF" < "\u{1F600}").toBe(false);
    expect(lower(5, "abc")).toBe(true);
    const columns: [KeyColumnSql, KeyColumnSql] = [
      { sql: "completed_at", direction: "desc", kind: "timestamp" },
      { sql: "seq", direction: "desc", kind: "integer" },
    ];
    // That range and cursor wrote only the cursor (the range end was taken as implied) and listed an extra row; now
    // neither value is a bound, so it is refused, as is every value outside its column's kind.
    expect(() => keyBoundsSql(columns, { before: "\uFFFF" }, ["\u{1F600}", 0])).toThrow(/not of kind timestamp/);
    const instant = "2026-01-01T00:00:00.000Z";
    for (const [range, after] of [
      [{ before: 5 }, undefined],
      [{ from: "2026-01-01T00:00:00Z" }, undefined],
      [{ from: "abc" }, [instant, 1]],
      [{}, [1_700_000_000_000, 1]],
      [{}, [instant, "1"]],
      [{}, [instant, 1.5]],
      [{}, [instant, 2 ** 53]],
      [{}, [instant]],
    ] as Array<[KeyRange, Array<string | number> | undefined]>)
      expect(() => keyBoundsSql(columns, range, after), JSON.stringify({ range, after })).toThrow();
    expect(() =>
      keyBoundsSql(
        [columns[0], { constant: "2" as unknown as number, direction: "desc", kind: "integer" }, columns[1]],
        undefined,
        [instant, 2, 1],
      ),
    ).toThrow(/not of kind integer/);
    expect(() => intersectInstants({ before: "\uFFFF" }, { before: "\u{1F600}" })).toThrow(/not of kind timestamp/);
    expect(() => intersectInstants({ from: 5 as unknown as string })).toThrow();
    // Within a kind the two orders agree, across the whole layout and the safe integers.
    const next = generator(3);
    const pad = (value: number, width: number) => String(value).padStart(width, "0");
    const randomInstant = () =>
      `${pad(next(10_000), 4)}-${pad(1 + next(12), 2)}-${pad(1 + next(28), 2)}T${pad(next(24), 2)}:${pad(next(60), 2)}:${pad(next(60), 2)}.${pad(next(1000), 3)}Z`;
    const integers = [Number.MIN_SAFE_INTEGER, -(2 ** 31), -1, 0, 1, 2 ** 31, 2 ** 52 + 1, Number.MAX_SAFE_INTEGER];
    for (let trial = 0; trial < 500; trial += 1) {
      const [a, b] = [randomInstant(), randomInstant()];
      expect(lower(a, b), `${a} ${b}`).toBe(a < b);
      const [x, y] = [integers[next(integers.length)]!, integers[next(integers.length)]! - next(3)];
      expect(lower(x, y), `${x} ${y}`).toBe(x < y);
    }
  });
});

describe("a cursor belongs to its range", () => {
  it("refuses a cursor written for one range when the list is read with another, and accepts it for its own", () => {
    const db = setup(200);
    const spec = makeSpec();
    const rangeA: KeyRange = { from: "2026-01-01T00:00:00.000Z", before: "2026-01-01T00:00:30.000Z" };
    const rangeB: KeyRange = { from: "2026-01-01T00:00:00.000Z", before: "2026-01-01T00:00:20.000Z" };
    const first = runKeyset<Row>(db, spec, { limit: 5, filter: FILTER, range: rangeA }, build);
    if ("outcome" in first || !("nextCursor" in first.completeness)) throw new Error("expected a cursor");
    const cursor = first.completeness.nextCursor;
    const reason = (range: KeyRange | undefined) => {
      const result = runKeyset<Row>(db, spec, { cursor, limit: 5, filter: FILTER, range }, build);
      return "outcome" in result ? result.reason : "accepted";
    };
    expect(reason(rangeA)).toBe("accepted");
    // The filter is the same: only the range tells the two lists apart, and the reader did not repeat it in the filter.
    expect(reason(rangeB)).toBe("other_query");
    expect(reason({ from: rangeA.from })).toBe("other_query");
    expect(reason({ before: rangeA.from, from: rangeA.before })).toBe("other_query");
    expect(reason(undefined)).toBe("other_query");
    // A range with no end is no range: a cursor of the unranged list is accepted by it.
    const unranged = runKeyset<Row>(db, spec, { limit: 5, filter: FILTER }, build);
    if ("outcome" in unranged || !("nextCursor" in unranged.completeness)) throw new Error("expected a cursor");
    const plain = runKeyset<Row>(
      db,
      spec,
      { cursor: unranged.completeness.nextCursor, filter: FILTER, range: {} },
      build,
    );
    expect("outcome" in plain).toBe(false);
  });
});
