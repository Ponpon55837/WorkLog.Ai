import { afterEach, describe, expect, it } from "vitest";
import {
  READ_BUDGETS,
  UNBOUNDED_PLAN_ALLOWANCES,
  budgetViolation,
  type ReadPathName,
} from "../../packages/storage/src/query/read-budget.js";
import { withReadProbe, type ReadProbeTotals } from "../../packages/storage/src/query/read-probe.js";
import {
  KNOWN_UNBOUNDED_PATHS,
  READ_BUDGET_PATHS,
  createReadBudgetFixture,
  type ReadBudgetFixture,
  type ReadBudgetPath,
} from "../helpers/read-budget-fixture.js";

const SMALL_HISTORY = 40;
const LARGE_HISTORY = 400;
const fixtures: ReadBudgetFixture[] = [];
const KNOWN = new Set(KNOWN_UNBOUNDED_PATHS.map((path) => path.name));

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
});

/** The rows a path reads, without the rows the exact total of a known page-number list counted (Phase 3). */
function pageRows(name: string, totals: ReadProbeTotals | undefined): number {
  if (!totals) return 0;
  return KNOWN.has(name) ? totals.rows - totals.aggregatedRows : totals.rows;
}

function measure(history: number, paths: readonly ReadBudgetPath[] = READ_BUDGET_PATHS) {
  const fixture = createReadBudgetFixture(history);
  fixtures.push(fixture);
  return new Map(
    paths.map((path) => {
      const { totals } = withReadProbe(fixture.store.databaseHandle, () => path.run(fixture));
      return [path.name, totals] as const;
    }),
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
        const totals = runs.get(path.name);
        expect(totals?.executions, `${path.name} (${label}) executed nothing`).toBeGreaterThan(0);
        expect(
          budgetViolation(
            path.name as ReadPathName,
            path.items,
            { rows: pageRows(path.name, totals), bytes: totals?.bytes ?? 0 },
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
      expect(pageRows(path.name, large.get(path.name)), path.name).toBeLessThanOrEqual(
        pageRows(path.name, small.get(path.name)) + 2,
      );
    }
  });

  it("lists the paths that still read more rows as history grows, so the list shrinks when one is fixed", () => {
    const small = measure(SMALL_HISTORY, KNOWN_UNBOUNDED_PATHS);
    const large = measure(LARGE_HISTORY, KNOWN_UNBOUNDED_PATHS);
    for (const path of KNOWN_UNBOUNDED_PATHS) {
      expect(large.get(path.name)?.rows, path.name).toBeGreaterThan((small.get(path.name)?.rows ?? 0) + 2);
    }
  });
});
