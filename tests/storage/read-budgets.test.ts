import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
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

const SMALL_HISTORY = 40;
const LARGE_HISTORY = 400;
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

  // The product makes no statistics (the upgrade does not analyze), so each read keeps its plan whatever a file holds:
  // an analyzed 1.7 file upgrades with statistics for its old indexes and none for the ones 1.8 creates; a file
  // analyzed while it was nearly empty, or small, keeps statistics from then as it grows; statistics of different ages
  // sit side by side on one table. In the first state the Agent-reviewed list's per-item seek once took the older item
  // index and sorted every item's decisions.
  type Stat = { tbl: string; idx: string | null; stat: string };
  let smallStatistics: Stat[] | undefined;
  /** The statistics an ANALYZE writes for the fixture at its small size, taken once. */
  function statisticsOfSmallFile(): Stat[] {
    if (!smallStatistics) {
      const small = createReadBudgetFixture(SMALL_HISTORY);
      try {
        small.store.databaseHandle.exec("ANALYZE");
        smallStatistics = small.store.databaseHandle.prepare("SELECT tbl, idx, stat FROM sqlite_stat1").all() as Stat[];
      } finally {
        small.close();
      }
    }
    return smallStatistics;
  }
  /** Replaces the statistics of the indexes `chosen` picks with the small file's. */
  function useSmallStatistics(raw: DatabaseSync, chosen: (index: string | null, position: number) => boolean): void {
    const small = new Map(statisticsOfSmallFile().map((row) => [`${row.tbl}/${row.idx}`, row.stat]));
    const rows = raw.prepare("SELECT rowid, tbl, idx FROM sqlite_stat1 ORDER BY tbl, idx").all() as Array<
      Stat & { rowid: number }
    >;
    const update = raw.prepare("UPDATE sqlite_stat1 SET stat = ? WHERE rowid = ?");
    const positions = new Map<string, number>();
    for (const row of rows) {
      const position = positions.get(row.tbl) ?? 0;
      positions.set(row.tbl, position + 1);
      const stat = small.get(`${row.tbl}/${row.idx}`);
      if (stat !== undefined && chosen(row.idx, position)) update.run(stat, row.rowid);
    }
  }
  const STATISTICS_STATES: ReadonlyArray<{ name: string; prepare: (raw: DatabaseSync) => void }> = [
    {
      name: "an analyzed 1.7 file, upgraded",
      prepare: (raw) => {
        undoMigrationsAfter(raw, LAST_RELEASED_SCHEMA_VERSION);
        raw.exec("ANALYZE");
      },
    },
    {
      name: "statistics taken when every table held one row",
      prepare: (raw) => {
        raw.exec("ANALYZE");
        const rows = raw.prepare("SELECT rowid, stat FROM sqlite_stat1").all() as Array<{
          rowid: number;
          stat: string;
        }>;
        const update = raw.prepare("UPDATE sqlite_stat1 SET stat = ? WHERE rowid = ?");
        for (const row of rows)
          update.run(
            row.stat
              .split(" ")
              .map(() => "1")
              .join(" "),
            row.rowid,
          );
      },
    },
    {
      name: "statistics taken while the file was small, kept as it grew",
      prepare: (raw) => {
        raw.exec("ANALYZE");
        useSmallStatistics(raw, () => true);
      },
    },
    {
      name: "statistics of different ages on one table (every other index from the small file)",
      prepare: (raw) => {
        raw.exec("ANALYZE");
        useSmallStatistics(raw, (_, position) => position % 2 === 1);
      },
    },
  ];

  for (const state of STATISTICS_STATES) {
    it(`keeps the Agent-reviewed Knowledge first pages page-linear: ${state.name}`, () => {
      const measured = [400, 1200].map((history) => {
        const fixture = createReadBudgetFixture(history);
        fixtures.push(fixture);
        const directory = mkdtempSync(join(tmpdir(), "wi-rb-statistics-"));
        try {
          const path = join(directory, "work.sqlite");
          fixture.store.databaseHandle.exec(`VACUUM INTO '${path}'`);
          const raw = new DatabaseSync(path);
          state.prepare(raw);
          raw.close();
          const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
          try {
            const read = (run: () => unknown) => withReadProbe(store.databaseHandle, run).totals;
            return {
              one: read(() =>
                store.listAgentReviewedKnowledge({ projectRoot: fixture.root, limit: READ_BUDGET_PAGE_SIZE }),
              ),
              all: read(() => store.listAgentReviewedKnowledge({ limit: READ_BUDGET_PAGE_SIZE })),
            };
          } finally {
            store.close();
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      });
      const [small, large] = measured as [(typeof measured)[0], (typeof measured)[0]];
      expect(large.one.rows, "one project").toBe(small.one.rows);
      expect(large.all.rows, "all projects").toBe(small.all.rows);
      // The budgets are of a later page; a first page also counts the standing verdicts, one count row per project.
      const projects = 1 + READ_BUDGET_SIBLING_PROJECTS;
      const withoutCount = (totals: { rows: number; bytes: number }, counts: number) => ({
        ...totals,
        rows: totals.rows - counts,
      });
      for (const { one, all } of measured) {
        expect(one.sortedRows + all.sortedRows, "sorted rows").toBe(0);
        expect(
          budgetViolation("agentReview.reviewedKnowledge", READ_BUDGET_PAGE_SIZE, withoutCount(one, 1)),
          "one project",
        ).toBeUndefined();
        expect(
          budgetViolation(
            "agentReview.reviewedKnowledge (all projects)",
            READ_BUDGET_PAGE_SIZE,
            withoutCount(all, projects),
            projects,
          ),
          "all projects",
        ).toBeUndefined();
      }
    }, 300_000);
  }
});
