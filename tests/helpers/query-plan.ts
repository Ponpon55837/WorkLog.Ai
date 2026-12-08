// Captures the statements an action runs against one table and checks their plans, for the cursor plan tests.
import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import { UNBOUNDED_PLAN_ALLOWANCES } from "../../packages/storage/src/query/read-budget.js";
import { classifyPlan, type PlanStep } from "../../packages/storage/src/query/read-probe.js";

export type Captured = { sql: string; parameters: unknown[] };

/** A fresh database has no planner statistics; a user's database may have run ANALYZE. A plan must be bounded in both. */
export type StatState = "no-stats" | "analyzed";

export interface PlanRange {
  /** As the plan names it: the alias of the FROM clause when the statement gives one. */
  table: string;
  /** The index name, or `INTEGER PRIMARY KEY` for a rowid seek. */
  index: string;
  /** Columns the seek bounds, a row-value comparison `(a,b)<(?,?)` expanded to `a` and `b`. */
  columns: string[];
}

export interface PlanFacts {
  ranges: PlanRange[];
  /** A temporary B-tree sorts every match before the LIMIT (tie sorts do not count). */
  fullSort: boolean;
  /** Steps no index bounds, by the same classification as withReadProbe. */
  unbounded: string[];
  /** The raw plan, for assertion messages only. */
  detail: string;
}

const SEARCH_STEP =
  /^SEARCH (\S+)(?: AS \S+)? USING (?:COVERING INDEX (\S+)|INDEX (\S+)|(INTEGER PRIMARY KEY)|PRIMARY KEY) \((.*)\)$/;

/** Runs `action` and returns every statement matching `table` it executed, with the values it was bound to. */
export function capture(db: DatabaseSync, table: RegExp, action: () => void): Captured[] {
  const calls: Captured[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!table.test(sql) || /^\s*EXPLAIN/.test(sql)) return statement;
    for (const method of ["all", "get", "iterate"] as const) {
      const original = statement[method].bind(statement) as (...values: never[]) => unknown;
      (statement as unknown as Record<string, unknown>)[method] = (...values: never[]) => {
        calls.push({ sql, parameters: values });
        return original(...values);
      };
    }
    return statement;
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return calls;
}

function planSteps(db: DatabaseSync, call: Captured): PlanStep[] {
  return db.prepare(`EXPLAIN QUERY PLAN ${call.sql}`).all(...(call.parameters as never[])) as PlanStep[];
}

/**
 * The keys of a statement's final ORDER BY, whitespace made one space; a `LIMIT ?` after them is left out. Throws on a
 * statement it cannot read, a key with a function call included (#659 red team mfix L-d).
 */
export function declaredOrder(sql: string): string {
  const keys = /ORDER BY ([^()]+?)(?:\s+LIMIT \?)?\s*$/.exec(sql)?.[1];
  if (keys === undefined) throw new Error(`No final ORDER BY of plain keys in: ${sql}`);
  return keys.replace(/\s+/g, " ");
}

export function explain(db: DatabaseSync, call: Captured): string {
  return planSteps(db, call)
    .map((step) => step.detail)
    .join("\n");
}

/**
 * Runs `body` without planner statistics, then after ANALYZE. Statistics a test (or a migration) left behind are
 * deleted and the planner reloads the empty tables first, so the "no-stats" pass really plans without them. The
 * database stays analyzed afterwards.
 */
export function inBothStatStates(db: DatabaseSync, body: (state: StatState) => void): void {
  const hasStats = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_stat1'").get();
  if (hasStats) {
    db.exec("DELETE FROM sqlite_stat1");
    // ANALYZE of the schema table reloads the statistics tables into the planner.
    db.exec("ANALYZE sqlite_schema");
  }
  body("no-stats");
  db.exec("ANALYZE");
  body("analyzed");
}

function columnsOf(condition: string): string[] {
  return condition.split(" AND ").flatMap((term) => {
    const rowValue = /^\(([^)]*)\)/.exec(term.trim());
    if (rowValue) return rowValue[1]!.split(",").map((column) => column.trim());
    const column = /^(\w+)/.exec(term.trim());
    return column ? [column[1]!] : [];
  });
}

/** The ranges a statement seeks, whether it sorts every match, and its unbounded steps. */
export function planFacts(db: DatabaseSync, call: Captured): PlanFacts {
  const plan = planSteps(db, call);
  const details = plan.map((step) => step.detail);
  const ranges = details.flatMap((detail): PlanRange[] => {
    const search = SEARCH_STEP.exec(detail);
    if (!search) return [];
    const [, table, covering, plain, rowid, condition] = search;
    return [{ table: table!, index: covering ?? plain ?? rowid ?? "PRIMARY KEY", columns: columnsOf(condition!) }];
  });
  const { fullSort, unbounded } = classifyPlan(call.sql, plan);
  return { ranges, fullSort, unbounded, detail: details.join("\n") };
}

/**
 * Asserts the three facts of a bounded page read: every listed column is inside a seek of an index matching `range`
 * (pass undefined for a read that walks an index under its LIMIT and seeks nothing), nothing sorts every match, and every unbounded step is allowed with a reason (UNBOUNDED_PLAN_ALLOWANCES). The
 * message carries the plan, the SQLite version and `label` (pass the StatState), so a CI log is enough to diagnose.
 */
export function expectBoundedPlan(
  db: DatabaseSync,
  call: Captured,
  range: { index: RegExp; columns: readonly string[] } | undefined,
  label = "",
): PlanFacts {
  const facts = planFacts(db, call);
  const { version } = db.prepare("SELECT sqlite_version() AS version").get() as { version: string };
  const message = `${label} (SQLite ${version})\n${call.sql}\n${facts.detail}`;
  if (range) {
    const seek = facts.ranges.find(
      (candidate) =>
        range.index.test(candidate.index) && range.columns.every((column) => candidate.columns.includes(column)),
    );
    expect(seek, `no seek of ${String(range.index)} bounds ${range.columns.join(", ")}: ${message}`).toBeDefined();
  }
  expect(facts.fullSort, `sorts every match: ${message}`).toBe(false);
  const unexplained = facts.unbounded.filter(
    (step) => !UNBOUNDED_PLAN_ALLOWANCES.some((allowance) => allowance.step.test(step) && allowance.sql.test(call.sql)),
  );
  expect(unexplained, `unbounded steps: ${message}`).toEqual([]);
  return facts;
}
