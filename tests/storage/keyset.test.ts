import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  cursorForRow,
  finishKeyset,
  mergeInKeyOrder,
  planKeyset,
  runKeyset,
  type KeysetColumn,
  type KeysetPlan,
  type KeysetSpec,
} from "../../packages/storage/src/query/keyset.js";
import { cursorSchema } from "../../packages/schema/src/index.js";
import {
  CURSOR_MAX_LENGTH,
  KEYSET_CURSOR_SHAPES,
  cursorLength,
  type CursorValueKind,
} from "../../packages/core/src/keyset-cursor.js";

interface Row {
  id: string;
  project_id: string;
  completed_at: string;
  position: number;
  seq: number;
}

const SCOPE = { databaseId: "db-one" };
const FILTER = { projectId: "p1" };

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

  it("does not skip or repeat rows tied on every non-unique column", () => {
    const db = setup(60, 60);
    const rows = walk(db, makeSpec(), 7);
    expect(new Set(rows.map((row) => row.completed_at)).size).toBe(1);
    expect(rows).toHaveLength(60);
    expect(new Set(rows.map((row) => row.id)).size).toBe(60);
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

  it("emits the row-value form and a plan without a temp b-tree for uniform directions", () => {
    const db = setup(500);
    const spec = makeSpec();
    const first = runKeyset<Row>(db, spec, { limit: 5, filter: FILTER }, build);
    if ("outcome" in first || !("nextCursor" in first.completeness)) throw new Error("expected a cursor");
    const plan = planKeyset(spec, { cursor: first.completeness.nextCursor, filter: FILTER, limit: 5 }, SCOPE);
    if ("outcome" in plan) throw new Error("unexpected refusal");
    expect(plan.whereSql).toBe("AND (completed_at, seq) < (?, ?)");
    const { sql, parameters } = build(plan);
    const details = (
      db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters, plan.fetchLimit) as { detail: string }[]
    ).map((row) => row.detail);
    expect(details.join("\n")).toMatch(/SEARCH sessions USING (COVERING )?INDEX idx_sessions_project_completed/);
    expect(details.join("\n")).not.toContain("TEMP B-TREE");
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
      FILTER,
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
    expect(finishKeyset(makeSpec(), plan, rows, { filter: FILTER }, SCOPE).completeness).toEqual({ state: "complete" });
  });

  // Gate B3 (cursor half): a key time that is not a canonical instant is refused, so no page ends on a row whose cursor cannot be written.
  it("never puts text in a cursor", () => {
    const spec = makeSpec();
    const row = { id: "s1", project_id: "p1", completed_at: "2026-01-01T00:00:00.000Z", position: 0, seq: 1 };
    // A key time that is not a canonical instant is not a key value.
    expect(() => cursorForRow(spec, { ...row, completed_at: "Secret title" }, FILTER, SCOPE)).toThrow();
    const fine = cursorForRow(spec, row, { title: "Secret title" }, SCOPE);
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
    const cursor = cursorForRow(spec, row, FILTER, SCOPE);
    expect(cursor.length).toBe(cursorLength(shape));
    expect(cursor.length).toBeLessThanOrEqual(CURSOR_MAX_LENGTH);
    expect(cursorSchema.safeParse(cursor).success).toBe(true);
  });

  it("takes a timestamp as text only", () => {
    const numeric = makeSpec({
      columns: [{ ...completedAt, read: () => 1_700_000_000_000 as unknown as string }, seqColumn],
    });
    expect(() =>
      cursorForRow(numeric, { id: "s1", project_id: "p1", completed_at: "t", position: 0, seq: 0 }, FILTER, SCOPE),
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

  it("accepts its own cursors in the public input schema", () => {
    const cursor = cursorForRow(
      makeSpec(),
      { id: "s1", project_id: "p1", completed_at: "2026-01-01T00:00:00.000Z", position: 0, seq: 0 },
      FILTER,
      SCOPE,
    );
    expect(cursorSchema.safeParse(cursor).success).toBe(true);
    expect(cursorSchema.safeParse("").success).toBe(false);
    expect(cursorSchema.safeParse("a b").success).toBe(false);
    expect(cursorSchema.safeParse("a".repeat(CURSOR_MAX_LENGTH + 1)).success).toBe(false);
  });
});
