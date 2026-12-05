import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  READ_BUDGETS,
  UNBOUNDED_PLAN_ALLOWANCES,
  budgetViolation,
  type ReadPathName,
} from "../../packages/storage/src/query/read-budget.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  KNOWN_UNBOUNDED_PATHS,
  READ_BUDGET_PAGE_SIZE,
  READ_BUDGET_PATHS,
  READ_BUDGET_SIBLING_PROJECTS,
  createReadBudgetFixture,
  type ReadBudgetFixture,
  type ReadBudgetPath,
} from "../helpers/read-budget-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import {
  enterStatState,
  enterStats,
  HOSTILE_STAT_STATES,
  observeReads,
  STAT_STATES,
  takeStats,
  type ObservedRead,
  type StatRow,
} from "../helpers/stat-states.js";

const SMALL_HISTORY = 40;
const LARGE_HISTORY = 400;
/**
 * VM steps of the first page's exact total, per standing verdict and per project: one entry of the partial effective
 * index, the effective-decision seek and the Knowledge primary-key seek per verdict. Measured 37.0 to 37.4 steps per
 * verdict (4,935 for 133 verdicts in one project, 16,645 for 448 over five) in every statistics state below; the
 * bound leaves room for another SQLite build, not for a scan or a project walk per verdict (hundreds of steps each).
 */
const COUNT_STEPS_PER_VERDICT = 45;
const COUNT_STEPS_PER_PROJECT = 50;
const fixtures: ReadBudgetFixture[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
});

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
          budgetViolation(path.name as ReadPathName, path.items, totals ?? { rows: 0, bytes: 0 }, path.partitions),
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
      expect(large.get(path.name)?.rows, path.name).toBeLessThanOrEqual((small.get(path.name)?.rows ?? 0) + 2);
    }
  });

  it("lists the paths that still read more rows as history grows, so the list shrinks when one is fixed", () => {
    const small = measure(SMALL_HISTORY, KNOWN_UNBOUNDED_PATHS);
    const large = measure(LARGE_HISTORY, KNOWN_UNBOUNDED_PATHS);
    for (const path of KNOWN_UNBOUNDED_PATHS) {
      expect(large.get(path.name)?.rows, path.name).toBeGreaterThan((small.get(path.name)?.rows ?? 0) + 2);
    }
  });

  // The product makes no statistics (the upgrade does not analyze), so each read must keep its plan whatever a file
  // holds: none; a fresh ANALYZE; statistics from when the file was small; statistics of different ages on one table;
  // an analyzed 1.7 file, upgraded (statistics for its old indexes, none for the ones 1.8 creates); and statistics no
  // ANALYZE of the data writes (`HOSTILE_STAT_STATES`: one row per table, garbage, every prefix unique, no prefix
  // useful, only one table analyzed, skewed claims). This SQLite has no STAT4, so `sqlite_stat1` is all there is. The
  // work is counted in VM steps where Node reports them (`StatementSync.stat`, Node 26): returned rows cannot see a
  // correlated subquery that scans a table per row, or a count that returns one row. Without VM steps the plans are
  // checked instead.
  describe("Agent-reviewed Knowledge first pages in every statistics state", () => {
    const histories = [400, 1200] as const;
    const files = new Map<number, string>();
    const directory = mkdtempSync(join(tmpdir(), "wi-rb-statistics-"));
    let old: StatRow[] = [];
    const roots = new Map<number, string>();
    type Setup = (raw: DatabaseSync, stats: { old: StatRow[]; fresh: StatRow[] }) => void;
    const states: Array<[string, Setup]> = [
      ...STAT_STATES.map((state): [string, Setup] => [
        state,
        (raw, stats) => enterStatState(raw, state, stats.old, stats.fresh),
      ]),
      [
        "an analyzed 1.7 file, upgraded",
        (raw) => {
          undoMigrationsAfter(raw, LAST_RELEASED_SCHEMA_VERSION);
          raw.exec("ANALYZE");
        },
      ],
      ...Object.entries(HOSTILE_STAT_STATES).map(([state, make]): [string, Setup] => [
        state,
        (raw, stats) => enterStats(raw, make(stats.fresh)),
      ]),
    ];

    beforeAll(() => {
      const small = createReadBudgetFixture(SMALL_HISTORY);
      try {
        old = takeStats(small.store.databaseHandle);
      } finally {
        small.close();
      }
      for (const history of histories) {
        const fixture = createReadBudgetFixture(history);
        try {
          const path = join(directory, `history-${history}.sqlite`);
          fixture.store.databaseHandle.exec(`VACUUM INTO '${path}'`);
          files.set(history, path);
          roots.set(history, fixture.root);
        } finally {
          fixture.close();
        }
      }
    }, 300_000);

    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    /** Each statement's work for the first page of one project and of every project, at one history size. */
    function firstPages(history: number, setup: Setup) {
      const path = join(directory, `state-${history}.sqlite`);
      copyFileSync(files.get(history)!, path);
      const raw = new DatabaseSync(path);
      const fresh = takeStats(raw);
      setup(raw, { old, fresh });
      raw.close();
      const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
      try {
        const read = (run: () => unknown) => {
          const { result, reads } = observeReads(store.databaseHandle, run);
          return { total: (result as { total?: number }).total ?? 0, reads };
        };
        return {
          one: read(() =>
            store.listAgentReviewedKnowledge({ projectRoot: roots.get(history)!, limit: READ_BUDGET_PAGE_SIZE }),
          ),
          all: read(() => store.listAgentReviewedKnowledge({ limit: READ_BUDGET_PAGE_SIZE })),
        };
      } finally {
        store.close();
        rmSync(path, { force: true });
      }
    }

    const isCount = (read: ObservedRead) => /\bCOUNT\(\*\)/.test(read.sql);
    const steps = (reads: readonly ObservedRead[]) => reads.reduce((sum, read) => sum + (read.vmSteps ?? 0), 0);

    for (const [name, setup] of states) {
      it(
        name,
        () => {
          const [small, large] = histories.map((history) => firstPages(history, setup)) as [
            ReturnType<typeof firstPages>,
            ReturnType<typeof firstPages>,
          ];
          for (const scope of ["one", "all"] as const) {
            const label = `${name}, ${scope === "one" ? "one project" : "all projects"}`;
            expect(large[scope].total, `${label}: the history grew`).toBeGreaterThan(small[scope].total);
            if (small[scope].reads.some((read) => read.vmSteps !== undefined)) {
              // The page, its Knowledge rows and their trust counts: the same work at 400 and 1,200 Sessions
              // (measured 1,027 steps for one project and 1,252 for all, at both sizes, in every state).
              const pageSteps = [small, large].map((run) => steps(run[scope].reads.filter((read) => !isCount(read))));
              expect(pageSteps[1], `${label}: page steps ${pageSteps.join(" -> ")}`).toBeLessThanOrEqual(
                pageSteps[0]! * 1.05 + 20,
              );
              // The exact total of the first page counts every standing verdict: linear in them, never per verdict
              // times the history (Phase 3 replaces it with a counter). The per-verdict cost is a constant of the plan.
              for (const run of [small, large]) {
                const countSteps = steps(run[scope].reads.filter(isCount));
                expect(countSteps, `${label}: count steps for ${run[scope].total} verdicts`).toBeLessThanOrEqual(
                  COUNT_STEPS_PER_VERDICT * run[scope].total +
                    COUNT_STEPS_PER_PROJECT * (1 + READ_BUDGET_SIBLING_PROJECTS),
                );
              }
            }
            for (const read of [...small[scope].reads, ...large[scope].reads]) {
              // Every table these reads touch is sought by an index the statement names or by its primary key; only
              // the ID list, the project list and the one-row revision table are scanned.
              for (const step of read.plan.split("\n")) {
                expect(step, `${label}: ${read.sql}`).not.toMatch(
                  /^SCAN (?!\S+ VIRTUAL TABLE|projects\b|change_revisions\b|CONSTANT ROW)/,
                );
                expect(step, `${label}: ${read.sql}`).not.toMatch(
                  /^SEARCH k (?!(?:EXISTS )?USING INDEX sqlite_autoindex_knowledge_1 \(id=\?\))/,
                );
                expect(step, `${label}: ${read.sql}`).not.toMatch(/TEMP B-TREE FOR (?:ORDER BY|DISTINCT)/);
              }
            }
          }
        },
        120_000,
      );
    }
  });
});
