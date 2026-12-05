import { afterEach, describe, expect, it } from "vitest";
import {
  READ_BUDGETS,
  UNBOUNDED_PLAN_ALLOWANCES,
  budgetViolation,
  type ReadPathName,
} from "../../packages/storage/src/query/read-budget.js";
import { exactTotalRows, withReadProbe, type ReadProbeTotals } from "../../packages/storage/src/query/read-probe.js";
import {
  KNOWN_UNBOUNDED_PATHS,
  READ_BUDGET_PAGE_SIZE,
  READ_BUDGET_PATHS,
  createReadBudgetFixture,
  type ReadBudgetFixture,
  type ReadBudgetPath,
} from "../helpers/read-budget-fixture.js";

const SMALL_HISTORY = 40;
const LARGE_HISTORY = 400;
const fixtures: ReadBudgetFixture[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
});

/**
 * The rows a path read, without the rows its page-number list's exact total counted (Phase 3 counters). Only the one
 * statement that produced the returned total is taken out (`exactTotalRows`); any other count stays in.
 */
function pageRows(read: { value: unknown; totals: ReadProbeTotals } | undefined): number {
  if (!read) return 0;
  const total = (read.value as { pageInfo?: { total?: unknown } } | undefined)?.pageInfo?.total;
  return read.totals.rows - (typeof total === "number" ? exactTotalRows(read.totals, total) : 0);
}

function measure(history: number, paths: readonly ReadBudgetPath[] = READ_BUDGET_PATHS) {
  const fixture = createReadBudgetFixture(history);
  fixtures.push(fixture);
  return new Map(
    paths.map((path) => [path.name, withReadProbe(fixture.store.databaseHandle, () => path.run(fixture))] as const),
  );
}

describe("read budgets", () => {
  it("covers exactly the declared paths", () => {
    expect(READ_BUDGET_PATHS.map((path) => path.name).sort()).toEqual(Object.keys(READ_BUDGETS).sort());
  });

  it("keeps every path inside its page-linear budget at both history sizes", () => {
    const small = measure(SMALL_HISTORY);
    const large = measure(LARGE_HISTORY);
    for (const path of READ_BUDGET_PATHS) {
      for (const [label, runs] of [
        ["small", small],
        ["large", large],
      ] as const) {
        const read = runs.get(path.name);
        expect(read?.totals.executions, `${path.name} (${label}) executed nothing`).toBeGreaterThan(0);
        expect(
          budgetViolation(
            path.name as ReadPathName,
            path.items,
            { rows: pageRows(read), bytes: read?.totals.bytes ?? 0 },
            path.partitions,
          ),
          `${path.name} (${label})`,
        ).toBeUndefined();
      }
    }
  });

  it("runs no plan step that no index bounds unless it is allowed with a reason", () => {
    const fixture = createReadBudgetFixture(SMALL_HISTORY);
    fixtures.push(fixture);
    const used = new Set<number>();
    const unexplained: string[] = [];
    for (const path of READ_BUDGET_PATHS) {
      const { totals } = withReadProbe(fixture.store.databaseHandle, () => path.run(fixture));
      for (const read of totals.unbounded) {
        for (const step of read.steps) {
          const allowed = UNBOUNDED_PLAN_ALLOWANCES.findIndex(
            (allowance) => allowance.step === step && allowance.sql.test(read.sql),
          );
          if (allowed === -1) unexplained.push(`${path.name}: ${step} in ${read.sql}`);
          else used.add(allowed);
        }
      }
    }
    expect(unexplained).toEqual([]);
    const unused = UNBOUNDED_PLAN_ALLOWANCES.filter((_, index) => !used.has(index)).map((entry) => entry.step);
    expect(unused, "allowances no budget path uses").toEqual([]);
  });

  it("does not read more rows when the history is ten times larger", () => {
    const small = measure(SMALL_HISTORY);
    const large = measure(LARGE_HISTORY);
    for (const path of READ_BUDGET_PATHS) {
      expect(pageRows(large.get(path.name)), path.name).toBeLessThanOrEqual(pageRows(small.get(path.name)) + 2);
    }
  });

  it("lists the paths that still read more rows as history grows, so the list shrinks when one is fixed", () => {
    const small = measure(SMALL_HISTORY, KNOWN_UNBOUNDED_PATHS);
    const large = measure(LARGE_HISTORY, KNOWN_UNBOUNDED_PATHS);
    for (const path of KNOWN_UNBOUNDED_PATHS) {
      expect(large.get(path.name)?.totals.rows, path.name).toBeGreaterThan(
        (small.get(path.name)?.totals.rows ?? 0) + 2,
      );
    }
  });

  it("takes only the list's own total out of a page-number page, so a second count stays in its rows", () => {
    // A page-number list that also ran an O(history) count of the project's work events: only the total is taken out.
    const withExtraCount: ReadBudgetPath = {
      name: "sessions.list",
      items: READ_BUDGET_PAGE_SIZE,
      run: (fixture) => {
        const page = READ_BUDGET_PATHS.find((path) => path.name === "sessions.list")!.run(fixture);
        fixture.store.databaseHandle
          .prepare(
            "SELECT COUNT(*) AS n FROM work_events e JOIN sessions s ON s.id = e.session_id WHERE s.project_id = ?",
          )
          .get(fixture.projectId);
        return page;
      },
    };
    const small = measure(SMALL_HISTORY, [withExtraCount]).get("sessions.list");
    const large = measure(LARGE_HISTORY, [withExtraCount]).get("sessions.list");
    expect(large?.totals.aggregatedRows).toBeGreaterThan(700);
    expect(
      budgetViolation("sessions.list", READ_BUDGET_PAGE_SIZE, {
        rows: pageRows(large),
        bytes: large?.totals.bytes ?? 0,
      }),
    ).toBeDefined();
    expect(pageRows(large)).toBeGreaterThan(pageRows(small) + 2);
  });
});
