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
import { readReviewedKnowledgePage } from "../../packages/storage/src/agent-reviewed-knowledge-pages.js";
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
 * VM steps per applied decision: the exact total reads every applied, not overturned Knowledge decision of a project
 * through the partial `idx_agent_review_items_effective` and keeps those its effective-decision seek and Knowledge
 * primary-key seek confirm; a superseded decision costs the same entry and seek and is dropped. The page skips, the
 * same way, each superseded decision inside its time range. Measured on Node 26.14.0: 37.0 to 37.4 steps per applied
 * decision in the count in every statistics state below; per superseded decision exactly 36 in the count, 40 on the
 * first page and 44 on a cursor page (its keyset comparison) at 1,000 and 4,000. The bound is above the largest of
 * them, not room for a scan or a project walk per decision (hundreds of steps each). Phase 3 removes this cost: the
 * list and the total read one source keyed by item.
 */
const COUNT_STEPS_PER_APPLIED_DECISION = 45;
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
        // The applied, not overturned decisions the count reads: of the listed project (named by its rows, since the
        // stored root is the normalized path), or of every tracked project.
        const read = (run: () => unknown, oneProject = false) => {
          const { result, reads } = observeReads(store.databaseHandle, run);
          const page = result as { total?: number; items?: Array<{ knowledge: { projectId: string } }> };
          const project = oneProject ? page.items?.[0]?.knowledge.projectId : undefined;
          if (oneProject && !project) throw new Error("the one-project page listed nothing");
          const { applied } = store.databaseHandle
            .prepare(
              `SELECT COUNT(*) AS applied FROM agent_review_request_items i JOIN projects p ON p.id = i.project_id
               WHERE p.status = 'tracked' AND (? IS NULL OR p.id = ?) AND i.item_kind = 'knowledge'
                 AND i.outcome = 'applied' AND i.overturned_at IS NULL`,
            )
            .get(project ?? null, project ?? null) as { applied: number };
          return { total: page.total ?? 0, applied, reads };
        };
        const root = roots.get(history)!;
        return {
          one: read(() => store.listAgentReviewedKnowledge({ projectRoot: root, limit: READ_BUDGET_PAGE_SIZE }), true),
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
            expect(
              large[scope].applied,
              `${label}: the applied decisions hold the standing ones`,
            ).toBeGreaterThanOrEqual(large[scope].total);
            if (small[scope].reads.some((read) => read.vmSteps !== undefined)) {
              // The page, its Knowledge rows and their trust counts: the same work at 400 and 1,200 Sessions
              // (measured 1,027 steps for one project and 1,252 for all, at both sizes, in every state).
              const pageSteps = [small, large].map((run) => steps(run[scope].reads.filter((read) => !isCount(read))));
              expect(pageSteps[1], `${label}: page steps ${pageSteps.join(" -> ")}`).toBeLessThanOrEqual(
                pageSteps[0]! * 1.05 + 20,
              );
              // The exact total reads every applied, not overturned decision once, at a constant cost each: not per
              // decision times the history.
              for (const run of [small, large]) {
                const countSteps = steps(run[scope].reads.filter(isCount));
                expect(countSteps, `${label}: count steps for ${run[scope].applied} applied`).toBeLessThanOrEqual(
                  COUNT_STEPS_PER_APPLIED_DECISION * run[scope].applied +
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

  // The axis the statistics states cannot see: the standing verdicts stay the same and only superseded history grows.
  // The page walks `idx_agent_review_items_project_kind_decided` and skips each decision in its time range that is not
  // the effective one; the count reads every applied, not overturned decision of the partial index and drops the
  // superseded ones by the effective seek. Both are linear in that history, by a constant per decision; this pins the
  // constant, so a plan that turns it quadratic (round 4) fails. Phase 3 reads the list and the total from one source
  // keyed by item, which removes both.
  describe("Agent-reviewed Knowledge with a fixed result and a growing superseded history", () => {
    const STANDING = 133;
    const LIMIT = 20;
    const directory = mkdtempSync(join(tmpdir(), "wi-rb-superseded-"));
    type Where = "within" | "older";
    /**
     * `within`: earlier applied decisions of the Knowledge at `rank` (0 = newest), timed between it and the next older
     * standing verdict, so they lie inside the time range of the page that shows it. `older`: earlier decisions of the
     * newest Knowledge, older than every standing verdict, outside every page read here.
     */
    function build(superseded: number, where: Where, rank: number): string {
      const path = join(directory, `${where}-${rank}-${superseded}.sqlite`);
      new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } }).close();
      const raw = new DatabaseSync(path);
      try {
        const at = (second: number) => new Date(Date.UTC(2026, 0, 2) + second * 1000).toISOString();
        const request = raw.prepare(
          `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, item_count)
           VALUES (?, 'p1', ?, 'completed', '2026-01-01T00:00:00.000Z', 0)`,
        );
        const knowledge = raw.prepare(
          `INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, created_at, updated_at)
           VALUES (?, 'p1', ?, 'decision', ?, 'synthetic', ?, ?)`,
        );
        const decision = raw.prepare(
          `INSERT INTO agent_review_request_items (id, request_id, project_id, item_kind, item_id, position, fingerprint,
             verdict, outcome, reason, knowledge_id, decided_at, decision_sequence)
           VALUES (?, ?, 'p1', 'knowledge', ?, ?, ?, 'confirm', 'applied', 'synthetic', ?, ?, ?)`,
        );
        raw.exec("BEGIN");
        raw
          .prepare(
            `INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
             VALUES ('p1', 'P', '/wi-fixture/superseded', 'tracked', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
          )
          .run();
        request.run("r-standing", "r-standing");
        const BASE = 10_000_000;
        // Standing verdict i at BASE + 1,000 i seconds: the newest is i = STANDING - 1.
        for (let i = 0; i < STANDING; i += 1) {
          knowledge.run(`k${i}`, `k${i}`, `t${i}`, at(0), at(0));
          decision.run(`d${i}`, "r-standing", `k${i}`, i, `f${i}`, `k${i}`, at(BASE + i * 1000), 1);
        }
        const target = STANDING - 1 - rank;
        for (let j = 0; j < superseded; j += 1) {
          // One request per decision: (request_id, item_kind, item_id) is unique.
          request.run(`r-h${j}`, `r-h${j}`);
          const second = where === "within" ? BASE + (target - 1) * 1000 + 1 + (j % 998) : j;
          decision.run(`h${j}`, `r-h${j}`, `k${target}`, 0, `fh${j}`, `k${target}`, at(second), 0);
        }
        raw.exec("COMMIT");
        raw.exec("ANALYZE");
      } finally {
        raw.close();
      }
      return path;
    }

    function pages(path: string) {
      const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
      try {
        const db = store.databaseHandle;
        const first = observeReads(db, () => readReviewedKnowledgePage(db, "p1", { limit: LIMIT }));
        if ("outcome" in first.result) throw new Error(first.result.reason);
        const { completeness } = first.result;
        if (!("nextCursor" in completeness) || !completeness.nextCursor)
          throw new Error("the first page has no next cursor");
        const cursor = completeness.nextCursor;
        const next = observeReads(db, () => readReviewedKnowledgePage(db, "p1", { limit: LIMIT, cursor }));
        if ("outcome" in next.result) throw new Error(next.result.reason);
        const isCount = (read: ObservedRead) => /\bCOUNT\(\*\)/.test(read.sql);
        const sum = (reads: readonly ObservedRead[]) => reads.reduce((total, read) => total + (read.vmSteps ?? 0), 0);
        return {
          measured: first.reads.some((read) => read.vmSteps !== undefined),
          total: first.result.total,
          ids: [first.result.rows.map((row) => row.id), next.result.rows.map((row) => row.id)],
          page: [sum(first.reads.filter((read) => !isCount(read))), sum(next.reads)],
          count: sum(first.reads.filter(isCount)),
        };
      } finally {
        store.close();
      }
    }

    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    it("costs a constant per superseded decision in the page's range and per applied decision in the count", () => {
      const base = pages(build(0, "older", 0));
      expect(base.total).toBe(STANDING);
      const sizes = [1000, 4000] as const;
      // [label, where, rank of the Knowledge whose history grows, which page's range holds it]
      const cases: Array<[string, Where, number, 0 | 1 | undefined]> = [
        ["within the first page's range", "within", 0, 0],
        ["within the next page's range", "within", LIMIT, 1],
        ["older than every standing verdict", "older", 0, undefined],
      ];
      for (const [label, where, rank, inPage] of cases) {
        const runs = sizes.map((size) => ({ size, ...pages(build(size, where, rank)) }));
        for (const run of runs) {
          const name = `${label}, ${run.size} superseded`;
          expect(run.ids, `${name}: the same pages`).toEqual(base.ids);
          expect(run.total, `${name}: the same total`).toBe(base.total);
          if (!base.measured) continue;
          for (const page of [0, 1] as const) {
            const inRange = page === inPage ? run.size : 0;
            expect(run.page[page], `${name}: page ${page + 1} steps (base ${base.page[page]})`).toBeLessThanOrEqual(
              base.page[page]! + COUNT_STEPS_PER_APPLIED_DECISION * inRange,
            );
          }
          expect(run.count, `${name}: count steps`).toBeLessThanOrEqual(
            COUNT_STEPS_PER_APPLIED_DECISION * (STANDING + run.size) + COUNT_STEPS_PER_PROJECT,
          );
        }
        if (!base.measured) continue;
        // Linear: the steps each superseded decision adds are the same at 1,000 and 4,000.
        const slopes = (pick: (run: (typeof runs)[number]) => number, from: number) =>
          runs.map((run) => (pick(run) - from) / run.size);
        const series: Array<[string, number[]]> = [["count", slopes((run) => run.count, base.count)]];
        if (inPage !== undefined) series.push(["page", slopes((run) => run.page[inPage]!, base.page[inPage]!)]);
        for (const [what, [small, large]] of series) {
          expect(
            Math.abs(large! - small!),
            `${label}: ${what} steps per decision ${small} -> ${large}`,
          ).toBeLessThanOrEqual(0.05 * small!);
        }
      }
    }, 300_000);
  });
});
