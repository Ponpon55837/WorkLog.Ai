import { afterEach, describe, expect, it } from "vitest";
import {
  READ_BUDGETS,
  UNBOUNDED_PLAN_ALLOWANCES,
  budgetViolation,
  type ReadPathName,
} from "../../packages/storage/src/query/read-budget.js";
import { vmStepsAvailable, withReadProbe, type ReadProbeTotals } from "../../packages/storage/src/query/read-probe.js";
import { phaseEnded, toleranceBand } from "../../packages/storage/bench/lib/work-gates.mjs";
import { inBothStatStates, type StatState } from "../helpers/query-plan.js";
import {
  KNOWN_UNBOUNDED_PATHS,
  KNOWN_WORK_GROWTH,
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

function measure(history: number, paths: readonly ReadBudgetPath[] = READ_BUDGET_PATHS, state: StatState = "no-stats") {
  const fixture = createReadBudgetFixture(history);
  fixtures.push(fixture);
  // A fresh fixture has no planner statistics; the analyzed state is a fresh fixture after ANALYZE, so both are cold.
  if (state === "analyzed") fixture.store.databaseHandle.exec("ANALYZE");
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
          budgetViolation(path.name as ReadPathName, path.items, totals ?? { rows: 0, bytes: 0 }, path.partitions),
          `${path.name} (${label})`,
        ).toBeUndefined();
      }
    }
  });

  it("runs no plan step that no index bounds unless it is allowed with a reason, with and without statistics", () => {
    const fixture = createReadBudgetFixture(SMALL_HISTORY);
    fixtures.push(fixture);
    const used = new Set<number>();
    const unexplained: string[] = [];
    // The probe reads a statement's plan once per probe, so each state plans afresh.
    inBothStatStates(fixture.store.databaseHandle, (state) => {
      for (const path of READ_BUDGET_PATHS) {
        const { totals } = withReadProbe(fixture.store.databaseHandle, () => path.run(fixture));
        for (const read of totals.unbounded) {
          for (const step of read.steps) {
            const allowed = UNBOUNDED_PLAN_ALLOWANCES.findIndex(
              (allowance) => allowance.step.test(step) && allowance.sql.test(read.sql),
            );
            if (allowed === -1) unexplained.push(`${path.name} (${state}): ${step} in ${read.sql}`);
            else used.add(allowed);
          }
        }
      }
    });
    expect(unexplained).toEqual([]);
    const unused = UNBOUNDED_PLAN_ALLOWANCES.filter((_, index) => !used.has(index)).map((entry) => String(entry.step));
    expect(unused, "allowances no budget path uses").toEqual([]);
  });

  it("does not read more rows when the history is ten times larger", () => {
    const small = measure(SMALL_HISTORY);
    const large = measure(LARGE_HISTORY);
    for (const path of READ_BUDGET_PATHS) {
      expect(large.get(path.name)?.rows, path.name).toBeLessThanOrEqual((small.get(path.name)?.rows ?? 0) + 2);
    }
  });

  it("lists known violations only for a phase that has not ended", () => {
    const ended = [
      ...KNOWN_UNBOUNDED_PATHS.map((path) => [path.name, path.phase] as const),
      ...Object.entries(KNOWN_WORK_GROWTH).map(([name, entry]) => [name, entry.phase] as const),
    ].flatMap(([name, phase]) => {
      const problem = phaseEnded(phase);
      return problem ? [`${name}: ${problem}`] : [];
    });
    expect(ended).toEqual([]);
  });

  it("lists the paths that still read more rows as history grows, so the list shrinks when one is fixed", () => {
    const small = measure(SMALL_HISTORY, KNOWN_UNBOUNDED_PATHS);
    const large = measure(LARGE_HISTORY, KNOWN_UNBOUNDED_PATHS);
    for (const path of KNOWN_UNBOUNDED_PATHS) {
      expect(large.get(path.name)?.rows, path.name).toBeGreaterThan((small.get(path.name)?.rows ?? 0) + 2);
    }
  });

  it("does not do more SQL work when the history is ten times larger, without statistics or after ANALYZE, except the listed paths", () => {
    // The planner can pick another bound after ANALYZE (the product's maintenance runs it), so both states must hold.
    const states = (["no-stats", "analyzed"] as const).map((state) => ({
      state,
      small: measure(SMALL_HISTORY, READ_BUDGET_PATHS, state),
      large: measure(LARGE_HISTORY, READ_BUDGET_PATHS, state),
    }));
    // Executions everywhere (a per-row read raises them, and can lower VM steps while it does); VM steps as well where
    // Node reports them (Node 26.8+).
    const vm = vmStepsAvailable();
    if (!vm) console.warn(`VM steps not checked: Node ${process.version} has no StatementSync.stat (Node 26.8+).`);
    const grows = (before: ReadProbeTotals, after: ReadProbeTotals) =>
      after.executions > before.executions + 2 || (vm && after.vmSteps! > 1.25 * before.vmSteps! + 500);
    const growing = (before: ReadProbeTotals, after: ReadProbeTotals) =>
      [...after.bySql]
        .filter(([sql, entry]) => vm && entry.vmSteps! > 1.25 * (before.bySql.get(sql)?.vmSteps ?? 0) + 500)
        .map(([sql, entry]) => `${before.bySql.get(sql)?.vmSteps ?? 0} -> ${entry.vmSteps} steps: ${sql}`);
    for (const path of READ_BUDGET_PATHS) {
      const grew = states.flatMap(({ state, small, large }) => {
        const before = small.get(path.name)!;
        const after = large.get(path.name)!;
        if (!grows(before, after)) return [];
        const label = `${before.executions} -> ${after.executions} executions${vm ? `, ${before.vmSteps} -> ${after.vmSteps} VM steps` : ""}`;
        return [`${state}: ${label}\n${growing(before, after).join("\n")}`];
      });
      const known = KNOWN_WORK_GROWTH[path.name];
      if (!known) {
        expect(grew, path.name).toEqual([]);
        continue;
      }
      // A listed path that stops growing in both states leaves the list (on the leg that measures VM steps).
      if (vm) expect(grew.length, `${path.name}: remove it from KNOWN_WORK_GROWTH`).toBeGreaterThan(0);
      // A listed path may not grow further than its recorded work at 400 Sessions (the work baseline's tolerance).
      for (const { state, large } of states) {
        const after = large.get(path.name)!;
        const ceiling = known.at400[state];
        expect(after.executions, `${path.name} (${state}) executions over its recorded ceiling`).toBeLessThanOrEqual(
          toleranceBand("executions", ceiling.executions).high,
        );
        if (vm)
          expect(after.vmSteps!, `${path.name} (${state}) VM steps over its recorded ceiling`).toBeLessThanOrEqual(
            toleranceBand("vmSteps", ceiling.vmSteps).high,
          );
      }
    }
    expect(
      Object.keys(KNOWN_WORK_GROWTH).filter((name) => !READ_BUDGET_PATHS.some((path) => path.name === name)),
    ).toEqual([]);
    // Four fixtures (two sizes in two statistics states): about 45 s on a laptop.
  }, 180_000);
});
