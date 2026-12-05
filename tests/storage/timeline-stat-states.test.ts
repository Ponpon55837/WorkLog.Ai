// The timeline plans the same whatever the planner statistics hold: none, a fresh ANALYZE, statistics taken while the
// tables were small, and tables whose indexes carry statistics of two ages. Every statement of a first page, a page
// whose cursor is a Session, and one whose cursor is inside a Session's link rows must have the same plan for its bound
// values and return the same rows in every state.
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Completeness, TimelineQuery } from "../../packages/core/src/index.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type StatRow = { tbl: string; idx: string | null; stat: string };
type Observed = { sql: string; plan: string; rows: number };

// The same five states as the contracts stream's tests/helpers/stat-states.ts; kept inline until that helper is merged.
const STAT_STATES = ["none", "analyzed", "stale", "mixed", "mixed-inverse"] as const;
const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" } as const;
const minute = (index: number) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();

function takeStats(db: DatabaseSync): StatRow[] {
  db.exec("ANALYZE");
  const rows = db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx").all() as StatRow[];
  db.exec("DELETE FROM sqlite_stat1");
  db.exec("ANALYZE sqlite_schema");
  return rows;
}

function enterStatState(db: DatabaseSync, state: (typeof STAT_STATES)[number], old: StatRow[], fresh: StatRow[]) {
  const mixed = (inverse: boolean) => {
    const oldOf = new Map(old.map((row) => [`${row.tbl}\u0000${row.idx ?? ""}`, row]));
    const byTable = new Map<string, StatRow[]>();
    for (const row of fresh) byTable.set(row.tbl, [...(byTable.get(row.tbl) ?? []), row]);
    return [...byTable.values()].flatMap((rows) =>
      rows.map((row, index) =>
        index % 2 === (inverse ? 1 : 0) ? row : (oldOf.get(`${row.tbl}\u0000${row.idx ?? ""}`) ?? row),
      ),
    );
  };
  db.exec("DELETE FROM sqlite_stat1");
  const rows = { none: [], analyzed: fresh, stale: old, mixed: mixed(false), "mixed-inverse": mixed(true) }[state];
  const insert = db.prepare("INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)");
  for (const row of rows) insert.run(row.tbl, row.idx, row.stat);
  db.exec("ANALYZE sqlite_schema");
}

/** Every statement `action` runs, with its plan for the values it was bound to and the rows pulled from it. */
function observe(db: DatabaseSync, action: () => void): Observed[] {
  const observed: Observed[] = [];
  const prepare = db.prepare.bind(db);
  const planOf = (sql: string, values: unknown[]) =>
    /^\s*(SELECT|INSERT|DELETE|WITH)/i.test(sql)
      ? (prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(values as never[])) as Array<{ detail: string }>)
          .map((row) => row.detail)
          .join("\n")
      : "";
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (/^\s*(PRAGMA|BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return statement;
    for (const method of ["all", "get", "run"] as const) {
      const original = statement[method].bind(statement) as (...values: never[]) => unknown;
      (statement as unknown as Record<string, unknown>)[method] = (...values: never[]) => {
        const out = original(...values);
        const rows = method === "all" ? (out as unknown[]).length : method === "get" && out !== undefined ? 1 : 0;
        observed.push({ sql, plan: planOf(sql, values), rows });
        return out;
      };
    }
    const iterate = statement.iterate.bind(statement) as (...values: never[]) => Iterator<unknown>;
    statement.iterate = ((...values: never[]) => {
      const entry = { sql, plan: planOf(sql, values), rows: 0 };
      observed.push(entry);
      const inner = iterate(...values);
      return {
        next() {
          const result = inner.next();
          if (!result.done) entry.rows += 1;
          return result;
        },
        return(value?: unknown) {
          return inner.return?.(value) ?? { done: true, value: undefined };
        },
        [Symbol.iterator]() {
          return this;
        },
      };
    }) as never;
    return statement;
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return observed;
}

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

/** Two tracked projects and a paused one; Sessions, Knowledge and links grown from `from` for `count` rows. */
function grow(f: Fixture, projects: string[], add: ReturnType<typeof copyRows>, from: number, count: number) {
  const insertLink = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, ?, 'web', '2031-03-01T00:00:00.000Z')`,
  );
  const id = (index: number) => `st-${String(index).padStart(5, "0")}`;
  f.db.exec("BEGIN");
  for (let index = from; index < from + count; index += 1) {
    add({
      id: id(index),
      idempotency_key: id(index),
      project_id: projects[index % 5 < 2 ? 0 : index % 5 < 4 ? 1 : 2],
      completed_at: index % 7 === 0 ? "2031-04-02T00:00:00.000Z" : minute(index),
      started_at: index % 7 === 0 ? minute(index) : null,
      voided_at: index % 11 === 3 ? minute(index) : null,
    });
    if (index > 0)
      insertLink.run(`stl-${index}`, id(index), id(Math.floor(index / 3)), index % 2 ? "related" : "continues");
  }
  f.db.exec("COMMIT");
}

describe("timeline plans in every planner statistics state (#659 contracts)", () => {
  it("plans every statement of its pages the same and returns the same rows", () => {
    const f = fixture();
    const main = f.project("main");
    const second = f.project("second");
    const paused = f.project("paused");
    const template = f.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(f.finalize(main, "template", { completedAt: "2030-01-01T00:00:00.000Z", files: [] })) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "sessions", template);
    const projects = [main.id, second.id, paused.id];
    grow(f, projects, add, 0, 40);
    const old = takeStats(f.db);
    grow(f, projects, add, 40, 3_000);
    // A hub with many links on the first page, so pages end inside its link rows.
    const insertLink = f.db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, ?, 'web', '2031-03-01T00:00:00.000Z')`,
    );
    for (let index = 2_900; index < 2_990; index += 1)
      insertLink.run(`hub-${index}`, `st-${String(index).padStart(5, "0")}`, "st-02999", "related");
    f.store.updateProject(paused.id, { status: "paused" });
    const fresh = takeStats(f.db);

    const pages = (): Observed[] => {
      const observed: Observed[] = [];
      const read = (query: TimelineQuery) => {
        let result: ReturnType<typeof f.store.getTimeline> | undefined;
        observed.push(...observe(f.db, () => void (result = f.store.getTimeline({ ...RANGE, ...query }))));
        if (result?.outcome !== "timeline") throw new Error("Expected a timeline.");
        return result;
      };
      const first = read({ limit: 20 });
      const second = read({ limit: 20, cursor: nextOf(first.completeness) });
      read({ limit: 20, cursor: nextOf(second.completeness) });
      read({ limit: 20, projectId: main.id });
      return observed;
    };
    const byState = new Map(
      STAT_STATES.map((state) => {
        enterStatState(f.db, state, old, fresh);
        return [state, pages()] as const;
      }),
    );
    const reference = byState.get("none")!;
    expect(reference.filter((entry) => /page_anchors/.test(entry.sql)).length).toBeGreaterThan(14);
    const differing = [...byState].flatMap(([state, observed]) =>
      observed.flatMap((entry, index) =>
        entry.plan === reference[index]?.plan &&
        entry.rows === reference[index]?.rows &&
        entry.sql === reference[index]?.sql
          ? []
          : [
              `${state}: ${entry.sql.replace(/\s+/g, " ").slice(0, 120)}\n${reference[index]?.plan}\n=> ${entry.plan} (${reference[index]?.rows} -> ${entry.rows})`,
            ],
      ),
    );
    expect([...new Set(differing)]).toEqual([]);
  });
});
