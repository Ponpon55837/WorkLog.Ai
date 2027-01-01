import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  READ_BUDGETS,
  UNBOUNDED_PLAN_ALLOWANCES,
  budgetRows,
  budgetViolation,
  type ReadPathName,
} from "../../packages/storage/src/query/read-budget.js";
import { readReviewedKnowledgePage } from "../../packages/storage/src/agent-reviewed-knowledge-pages.js";
import {
  vmStepsAvailable,
  withReadProbe,
  type ReadProbeSqlTotals,
  type ReadProbeTotals,
} from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { answerCostProblems, type AnswerMeasurement } from "../../packages/storage/bench/lib/answer-costs.mjs";
import { liveViolations, readKnownViolations } from "../../packages/storage/bench/lib/work-gates.mjs";
import {
  READ_BUDGET_PAGE_SIZE,
  READ_BUDGET_PATHS,
  READ_BUDGET_SIBLING_PROJECTS,
  READ_BUDGET_ROOT_LENGTH,
  UNBUDGETED_PATHS,
  createReadBudgetFixture,
  type ReadBudgetFixture,
  type ReadBudgetPath,
} from "../helpers/read-budget-fixture.js";
import { observeReads, type ObservedRead } from "../helpers/observe-reads.js";
import {
  ANSWERS,
  answersOf,
  costs,
  readProblems,
  stepsNotJudged,
  type BudgetRead,
} from "../helpers/read-budget-answers.js";
import { insertProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/**
 * The growth that was excused until phase 3 ended. A ledger (scripts/check-work-baseline.mjs), so its entries stay, each
 * with a tombstone; none excuses a path any more.
 */
const excusedGrowth = readKnownViolations(
  readFileSync(new URL("../../packages/storage/bench/read-budget-known-growth.json", import.meta.url), "utf8"),
  "read-budget-known-growth.json",
);
const SMALL_HISTORY = 40;
const LARGE_HISTORY = 400;
/** Every read whose work is judged: those with a budget, and those only a formula and the growth limits hold. */
const JUDGED_PATHS = [...READ_BUDGET_PATHS, ...UNBUDGETED_PATHS];
/**
 * VM steps per applied decision: the exact total reads every applied, not overturned Knowledge decision of a project
 * through the partial `idx_agent_review_items_effective` and keeps those its effective-decision seek and Knowledge
 * primary-key seek confirm; a superseded decision costs the same entry and seek and is dropped. The page skips, the
 * same way, each superseded decision inside its time range. Measured on Node 26.14.0: 37.0 to 37.4 steps per applied
 * decision in the count below; per superseded decision exactly 36 in the count, 40 on the
 * first page and 44 on a cursor page (its keyset comparison) at 1,000 and 4,000. The bound is above the largest of
 * them, not room for a scan or a project walk per decision (hundreds of steps each). The superseded ones are no part of
 * the answer: one source keyed by item, for the list and the total, would leave them out (docs/testing.md).
 */
const COUNT_STEPS_PER_APPLIED_DECISION = 45;
/**
 * VM steps a page may add per superseded decision inside its range. The steps per row depend on SQLite's code
 * generation, not only on the plan: the same statements and file take 40 (first page) and 44 (cursor page) on SQLite
 * 3.54.1 (Node 26.14.0) but 42 and 46 on 3.49.2 and 3.50.4 (red team versions round 5, L1), so a bound of 45 would turn
 * red on a Node 26 whose SQLite generates two more opcodes per row, with no product change. 60 leaves that room and is
 * still far below a scan or a project walk per row (hundreds of steps each). Quadratic growth is caught by the slope
 * check below (the steps per superseded decision at 1,000 and 4,000 within 5% of each other), not by this bound.
 */
const PAGE_STEPS_PER_SUPERSEDED_DECISION = 60;
const COUNT_STEPS_PER_PROJECT = 50;
const fixtures: ReadBudgetFixture[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
});

function probe(path: ReadBudgetPath, fixture: ReadBudgetFixture, size = READ_BUDGET_PAGE_SIZE): BudgetRead {
  const { totals } = withReadProbe(fixture.store.databaseHandle, () => path.run(fixture, size));
  return { totals, facts: ANSWERS[path.name]?.(fixture, size) ?? {} };
}

function measure(history: number, paths: readonly ReadBudgetPath[] = JUDGED_PATHS): Map<string, BudgetRead> {
  const fixture = createReadBudgetFixture(history);
  fixtures.push(fixture);
  return new Map(paths.map((path) => [path.name, probe(path, fixture)]));
}

/** The rows a budget holds a probed path to (`budgetRows`: its exact total out, every other count in). */
function budgetRowsOf(name: string, totals: ReadProbeTotals | undefined): number {
  return totals ? budgetRows(name as ReadPathName, totals) : 0;
}

/** What scanning a Session costs a statement that leaves it out: the fewest steps SQLite can take for one. */
const STEPS_PER_SCANNED_SESSION = 3;

/** The read with `more` work: in the statement `match` names, or in another one of its own. */
function withMore(read: BudgetRead, match: string[] | undefined, more: Partial<ReadProbeSqlTotals>): BudgetRead {
  const add = <Work extends Partial<ReadProbeSqlTotals>>(work: Work): Work => ({
    ...work,
    ...Object.fromEntries(
      Object.entries(more).map(([key, value]) => [key, (Number(work[key as keyof Work]) || 0) + (value as number)]),
    ),
  });
  const bySql = new Map(
    [...read.totals.bySql].map(([sql, work]) => [
      sql,
      match?.every((fragment) => sql.includes(fragment)) ? add(work) : work,
    ]),
  );
  if (!match) bySql.set("another statement", add({ executions: 1 }) as ReadProbeSqlTotals);
  return { ...read, totals: { ...add(read.totals), bySql } };
}

/** What this engine leaves unchecked, in the name of every test: a pass here says nothing of the steps then. */
const NOT_CHECKED = !vmStepsAvailable()
  ? ` (VM steps NOT checked: Node ${process.version} does not count them)`
  : stepsNotJudged
    ? ` (steps of the formulas NOT checked: ${stepsNotJudged})`
    : "";

describe(`read budgets${NOT_CHECKED}`, () => {
  it("covers exactly the declared paths", () => {
    expect(READ_BUDGET_PATHS.map((path) => path.name).sort()).toEqual(Object.keys(READ_BUDGETS).sort());
  });

  // A Windows user name outside ASCII put the root under C:\Users\<name>\AppData\Local\Temp, and the fixture refused
  // it, failing `pnpm test` there (red team gates round 5, L2). The root no longer comes from the temporary directory.
  it("builds the same root whatever the temporary directory is", () => {
    const outer = makeTemporaryDirectory("wi-臨時-");
    const names = ["TMPDIR", "TEMP", "TMP"] as const;
    const saved = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = outer;
    try {
      const fixture = createReadBudgetFixture(SMALL_HISTORY);
      fixtures.push(fixture);
      const stored = fixture.store.databaseHandle
        .prepare(
          "SELECT DISTINCT length(root_path) AS characters, length(CAST(root_path AS BLOB)) AS bytes FROM projects",
        )
        .all();
      expect(stored).toEqual([{ characters: READ_BUDGET_ROOT_LENGTH, bytes: READ_BUDGET_ROOT_LENGTH }]);
    } finally {
      names.forEach((name, index) => {
        if (saved[index] === undefined) delete process.env[name];
        else process.env[name] = saved[index];
      });
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("keeps every path inside its page-linear budget at both history sizes", () => {
    const small = measure(SMALL_HISTORY);
    const large = measure(LARGE_HISTORY);
    for (const path of READ_BUDGET_PATHS) {
      for (const [label, runs] of [
        ["small", small],
        ["large", large],
      ] as const) {
        const read = runs.get(path.name)?.totals;
        expect(read?.executions, `${path.name} (${label}) executed nothing`).toBeGreaterThan(0);
        expect(
          budgetViolation(
            path.name as ReadPathName,
            path.items,
            { rows: budgetRowsOf(path.name, read), bytes: read?.bytes ?? 0 },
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
            (allowance) => allowance.step.test(step) && allowance.sql.test(read.sql),
          );
          if (allowed === -1) unexplained.push(`${path.name}: ${step} in ${read.sql}`);
          else used.add(allowed);
        }
      }
    }
    expect(unexplained).toEqual([]);
    const unused = UNBOUNDED_PLAN_ALLOWANCES.filter((_, index) => !used.has(index)).map((entry) => String(entry.step));
    expect(unused, "allowances no budget path uses").toEqual([]);
  });

  describe("the work of every path, at a history and at one ten times larger", () => {
    let small: Map<string, BudgetRead>;
    let large: Map<string, BudgetRead>;

    beforeAll(() => {
      small = measure(SMALL_HISTORY);
      large = measure(LARGE_HISTORY);
    }, 180_000);

    const problemsOf = (name: string, worse: (read: BudgetRead, history: number) => BudgetRead = (read) => read) =>
      readProblems(name, worse(small.get(name)!, SMALL_HISTORY), worse(large.get(name)!, LARGE_HISTORY));

    it.each(JUDGED_PATHS)("$name: what its answer costs, and a rest that does not grow", ({ name }) => {
      expect(problemsOf(name)).toEqual([]);
    });

    it.each(Object.keys(ANSWERS))("%s: fails a statement that does more than its answer costs", (name) => {
      for (const { cost, facts } of answersOf(large.get(name)!))
        for (const { statement, match, perRow } of cost.statements) {
          const things = Math.max(0, ...perRow.map(({ fact }) => facts[fact]!));
          if (things === 0) continue;
          const worse = (work: Partial<ReadProbeSqlTotals>) =>
            problemsOf(name, (read, history) => (history === LARGE_HISTORY ? withMore(read, match, work) : read));
          expect(worse({ executions: 1 }), `${statement}: run once more`).not.toEqual([]);
          for (const { fact, counted } of perRow)
            if (counted) expect(worse({ [counted]: 1 }), `${statement}: one more of ${fact}`).not.toEqual([]);
          if (vmStepsAvailable() && !stepsNotJudged && things > 50)
            expect(worse({ vmSteps: things }), `${statement}: a step more for each`).not.toEqual([]);
        }
    });

    it.each(JUDGED_PATHS)("$name: fails a read that does something for every Session of the history", ({ name }) => {
      const perSession = (work: Partial<ReadProbeSqlTotals>) =>
        problemsOf(name, (read, history) =>
          withMore(
            read,
            undefined,
            Object.fromEntries(Object.entries(work).map(([key, value]) => [key, (value as number) * history])),
          ),
        );
      expect(perSession({ executions: 1 }), "a statement run for each").not.toEqual([]);
      expect(perSession({ rows: 1 }), "a row for each").not.toEqual([]);
      expect(perSession({ aggregatedRows: 1 }), "each counted").not.toEqual([]);
      if (vmStepsAvailable())
        expect(perSession({ vmSteps: STEPS_PER_SCANNED_SESSION }), "each looked at and left out").not.toEqual([]);
    });
  });

  it("measures the numbers of its own formulas in enough shapes to settle them", () => {
    const shapes: Record<string, AnswerMeasurement[]> = {};
    for (const history of [SMALL_HISTORY, 100, LARGE_HISTORY]) {
      const fixture = createReadBudgetFixture(history);
      fixtures.push(fixture);
      for (const path of JUDGED_PATHS.filter(({ name }) => ANSWERS[name]))
        for (const size of [5, READ_BUDGET_PAGE_SIZE, 20]) {
          const read = probe(path, fixture, size);
          expect(readProblems(path.name, read, read), `${path.name}, ${size} of ${history}`).toEqual([]);
          for (const { name, facts, statements } of answersOf(read))
            (shapes[name] ??= []).push({ shape: `${size} of ${history}`, facts, answered: {}, statements });
        }
    }
    const own = Object.entries(costs).filter(([name]) => name.startsWith("read budget: "));
    expect(own.map(([name]) => name).filter((name) => !shapes[name])).toEqual([]);
    expect(own.flatMap(([name, cost]) => answerCostProblems(cost, shapes[name]!))).toEqual([]);
  }, 180_000);

  it("excuses the growth of no path, and shows every retired entry that is put back", () => {
    expect(Object.keys(liveViolations(excusedGrowth))).toEqual([]);
    for (const name of Object.keys(excusedGrowth)) {
      const back = structuredClone(excusedGrowth);
      for (const entry of back[name]!) for (const log of Object.values(entry.at ?? {})) log.pop();
      expect(Object.keys(liveViolations(back))).toEqual([name]);
    }
  });

  // The first pages of the Agent-reviewed Knowledge list at two history sizes. The work is counted in VM steps where
  // Node reports them (`StatementSync.stat`, Node 26): returned rows cannot see a correlated subquery that scans a table
  // per row, or a count that returns one row. Without VM steps the plans are checked instead.
  describe("Agent-reviewed Knowledge first pages", () => {
    const histories = [400, 1200] as const;
    const files = new Map<number, string>();
    const directory = makeTemporaryDirectory("wi-rb-first-pages-");
    const roots = new Map<number, string>();

    beforeAll(() => {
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
    function firstPages(history: number) {
      const path = join(directory, `pages-${history}.sqlite`);
      copyFileSync(files.get(history)!, path);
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

    it("read the same page work at 400 and 1,200 Sessions, and a constant per applied decision in the total", () => {
      const [small, large] = histories.map((history) => firstPages(history)) as [
        ReturnType<typeof firstPages>,
        ReturnType<typeof firstPages>,
      ];
      for (const scope of ["one", "all"] as const) {
        const label = scope === "one" ? "one project" : "all projects";
        expect(large[scope].total, `${label}: the history grew`).toBeGreaterThan(small[scope].total);
        expect(large[scope].applied, `${label}: the applied decisions hold the standing ones`).toBeGreaterThanOrEqual(
          large[scope].total,
        );
        if (small[scope].reads.some((read) => read.vmSteps !== undefined)) {
          // The page, its Knowledge rows and their trust counts: the same work at 400 and 1,200 Sessions
          // (measured 1,027 steps for one project and 1,252 for all, at both sizes).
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
    }, 120_000);
  });

  // The axis the page sizes above cannot see: the standing verdicts stay the same and only superseded history grows.
  // The page walks `idx_agent_review_items_project_kind_decided` and skips each decision in its time range that is not
  // the effective one; the count reads every applied, not overturned decision of the partial index and drops the
  // superseded ones by the effective seek. Both are linear in that history, by a constant per decision; this pins the
  // constant, so a plan that turns it quadratic (round 4) fails.
  describe("Agent-reviewed Knowledge with a fixed result and a growing superseded history", () => {
    const STANDING = 133;
    const LIMIT = 20;
    const directory = makeTemporaryDirectory("wi-rb-superseded-");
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
        const made = "2026-01-01T00:00:00.000Z";
        const project = { id: "p1", name: "P", root_path: "/wi-fixture/superseded", status: "tracked" };
        insertProject(raw, { ...project, created_at: made, updated_at: made });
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
              base.page[page]! + PAGE_STEPS_PER_SUPERSEDED_DECISION * inRange,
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
    const small = measure(SMALL_HISTORY, [withExtraCount]).get("sessions.list")!;
    const large = measure(LARGE_HISTORY, [withExtraCount]).get("sessions.list")!;
    expect(readProblems("sessions.list", small, large)).toContainEqual(expect.stringContaining("the rest: rows"));
    expect(large.totals.aggregatedRows).toBeGreaterThan(700);
    expect(
      budgetViolation("sessions.list", READ_BUDGET_PAGE_SIZE, {
        rows: budgetRowsOf("sessions.list", large.totals),
        bytes: large.totals.bytes,
      }),
    ).toBeDefined();
    expect(budgetRowsOf("sessions.list", large.totals)).toBeGreaterThan(
      budgetRowsOf("sessions.list", small.totals) + 2,
    );
  });

  it("finds a page-number list's total by its SQL, never by a count that has the same value", () => {
    const total =
      "SELECT COUNT(*) AS count FROM sessions s INDEXED BY idx_sessions_project_voided_completed WHERE s.project_id = ?";
    const other = "SELECT COUNT(*) AS n FROM work_events e WHERE e.session_id = ?";
    const entry = (executions: number, aggregatedRows: number): ReadProbeSqlTotals => ({
      executions,
      rows: executions,
      sortedRows: 0,
      aggregatedRows,
      bytes: 0,
      ms: 0,
      unboundedSteps: [],
      on: new Map(),
    });
    const totals = (bySql: Array<[string, ReturnType<typeof entry>]>) => ({
      rows: 15,
      aggregatedRows: bySql.reduce((sum, [, value]) => sum + value.aggregatedRows, 0),
      bySql: new Map(bySql),
    });
    // The total's statement, run once, is the one taken out; another count of the same value stays.
    expect(
      budgetRows(
        "sessions.list",
        totals([
          [total, entry(1, 40)],
          [other, entry(1, 40)],
        ]),
      ),
    ).toBe(15 + 40);
    // No total statement (a total the probe cannot read as COUNT(*)): a count that equals it is not taken for it.
    expect(budgetRows("sessions.list", totals([[other, entry(1, 40)]]))).toBe(15 + 40);
    // A total read twice takes nothing out: the budget fails closed.
    expect(budgetRows("sessions.list", totals([[total, entry(2, 80)]]))).toBe(15 + 80);
    // A path with no exact total keeps every count.
    expect(budgetRows("sessions.cursor", totals([[total, entry(1, 40)]]))).toBe(15 + 40);
  });
});
