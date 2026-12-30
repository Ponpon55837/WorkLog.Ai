import {
  readAnswerCosts,
  statementProblems,
  statementWork,
  withoutAnswer,
  type AnswerCost,
} from "../../packages/storage/bench/lib/answer-costs.mjs";
import type { ScaleCase } from "../../packages/storage/bench/lib/scale-gates.mjs";
import { countOf, feedbackFacts, type AnswerFacts } from "../../packages/storage/bench/lib/answer-facts.mjs";
import { knowledgeSearchFacts, projectFacts, storeFacts } from "../../packages/storage/bench/lib/answers/lists.mjs";
import { repositoryTolerance, workGrowth } from "../../packages/storage/bench/lib/work-gates.mjs";
import type { ReadProbeTotals } from "../../packages/storage/src/query/read-probe.js";
import type { ReadBudgetFixture } from "./read-budget-fixture.js";

/** The things a read's answer is made of, by the entry of scale-answer-costs.json that says what each costs. */
export type AnswerFactsByCost = Record<string, AnswerFacts>;

/** One probed read of a path, beside the facts its answer is judged by. */
export interface BudgetRead {
  totals: ReadProbeTotals;
  facts: AnswerFactsByCost;
}

/** The prefix of an entry that a read-budget path has to itself, for the scale case asks another question. */
const OWN = "read budget: ";
/** A list whose rows a formula does not hold may read this many more at the larger history. */
const ROW_SLACK = 2;

/** The register, and `stepsNotJudged`: why the steps of a formula are not judged here. The counts are, on any engine. */
export const { costs, engineMismatch: stepsNotJudged } = readAnswerCosts({
  node: process.version,
  sqlite: process.versions.sqlite!,
});
const tolerance = repositoryTolerance();

/** What was said of these Knowledge. The formulas are for people's confirmations, so any other report is refused. */
function confirmationsOf(fixture: ReadBudgetFixture, ids: string[]): number {
  const facts: AnswerFacts = feedbackFacts(fixture.store.databaseHandle, ids);
  const other = Object.entries(facts).filter(
    ([fact, count]) => count > 0 && fact !== "personConfirmations" && fact !== "knowledgeWithFeedback",
  );
  if (other.length > 0) throw new Error(`No formula holds these reports: ${JSON.stringify(other)}.`);
  return facts.personConfirmations ?? 0;
}

/**
 * What the paths with a formula count in `fixture` for a page of `size`, by path name: from the tables a person's writes
 * fill, never from the read.
 */
export const ANSWERS: Record<string, (fixture: ReadBudgetFixture, size: number) => AnswerFactsByCost> = {
  "sessions.list": ({ store, projectId }) => ({ "sessions.list": projectFacts(store.databaseHandle, projectId) }),
  "outstanding.list": ({ store, projectId }) => ({
    "outstanding.list": projectFacts(store.databaseHandle, projectId),
  }),
  "agentReads.list": ({ store, projectId }) => ({
    [`${OWN}agentReads.list`]: {
      projectAudits: countOf(
        store.databaseHandle,
        "SELECT COUNT(*) FROM agent_read_audit WHERE project_id = ?",
        projectId,
      ),
    },
  }),
  "knowledge.list": (fixture, size) => {
    const db = fixture.store.databaseHandle;
    const listed = db
      .prepare(
        `SELECT id FROM knowledge WHERE project_id = ? AND status = 'active' ORDER BY updated_at DESC, walk_seq DESC LIMIT ?`,
      )
      .all(fixture.projectId, size)
      .map(({ id }) => String(id));
    return {
      "knowledge.list": projectFacts(db, fixture.projectId),
      [`${OWN}knowledge.list`]: {
        listedKnowledge: listed.length,
        personConfirmations: confirmationsOf(fixture, listed),
      },
    };
  },
  "knowledge.search.compact": ({ store, projectId }, size) => ({
    "knowledge.search.compact": knowledgeSearchFacts(store.databaseHandle, { projectId, word: "hive", limit: size }),
  }),
  timeline: ({ store }) => ({
    [`${OWN}timeline`]: {
      sessions: countOf(
        store.databaseHandle,
        `SELECT COUNT(*) FROM sessions WHERE voided_at IS NULL AND completed_at >= '2025-12-31' AND completed_at < '2026-01-03'
           AND project_id IN (SELECT id FROM projects WHERE status = 'tracked')`,
      ),
    },
  }),
  "knowledgePages.list": ({ store }) => ({ "knowledgePages.list": storeFacts(store.databaseHandle) }),
  "knowledge.history": (fixture, size) => {
    const personConfirmations = confirmationsOf(fixture, [fixture.historyKnowledgeId]);
    return {
      [`${OWN}knowledge.history`]: {
        personConfirmations,
        laterConfirmations: Math.max(0, personConfirmations - size),
      },
    };
  },
};

/** The formulas of one read, each with the work its statements did. */
export function answersOf({ totals, facts }: BudgetRead) {
  return Object.entries(facts).map(([name, counted]) => {
    const cost: AnswerCost | undefined = costs[name];
    if (!cost) throw new Error(`scale-answer-costs.json has no "${name}".`);
    return { name, cost, facts: counted, statements: statementWork(cost, totals.bySql) };
  });
}

/** Why a statement with a formula did other work than its answer costs. */
function answerProblems(read: BudgetRead): string[] {
  return answersOf(read).flatMap(({ cost, facts, statements }) =>
    cost.statements.flatMap((statement, index) => {
      const { vmSteps, ...counts } = statements[index]!;
      const work = vmSteps === undefined || stepsNotJudged ? counts : { ...counts, vmSteps };
      return statementProblems(statement, facts, work, tolerance);
    }),
  );
}

/** The work of a read without what the formulas hold; `budgetRows` is every row left, returned or aggregated. */
function restOf(name: string, read: BudgetRead) {
  const { executions: statements, vmSteps, rows, aggregatedRows } = read.totals;
  const whole = {
    name,
    statements,
    rows,
    aggregatedRows,
    budgetRows: rows + aggregatedRows,
    ...(vmSteps === undefined ? {} : { vmSteps }),
  };
  return answersOf(read).reduce<ScaleCase>((rest, { cost, facts, statements: work }) => {
    const measured = { shape: name, facts, answered: {}, statements: work };
    return withoutAnswer(withoutAnswer(rest, cost, measured, "growth"), cost, measured, "budget");
  }, whole);
}

/**
 * How a statement without a formula grew with the history. Each is judged alone too: the slack of a read of many steps
 * would hide a scan in one of them.
 */
function statementGrowth(small: BudgetRead, large: BudgetRead): string[] {
  const held = answersOf(large).flatMap(({ cost }) => cost.statements);
  const none = { executions: 0, vmSteps: 0 };
  return [...large.totals.bySql].flatMap(([sql, work]) => {
    if (held.some(({ match }) => match.every((fragment) => sql.includes(fragment)))) return [];
    const [before, after] = [small.totals.bySql.get(sql) ?? none, work].map(({ executions, vmSteps }) => ({
      statements: executions,
      ...(vmSteps === undefined ? {} : { vmSteps }),
    })) as [{ statements: number }, { statements: number }];
    const growth = workGrowth(before, after);
    return growth ? [`"${sql.slice(0, 80)}": ${growth}`] : [];
  });
}

/**
 * Why the work of a path is not what its answer costs plus a rest that does not grow with the history: each statement
 * with a formula at both sizes, then the rest of the larger against the smaller, together and statement by statement.
 */
export function readProblems(name: string, small: BudgetRead, large: BudgetRead): string[] {
  const [before, after] = [restOf(name, small), restOf(name, large)] as const;
  const growth = workGrowth(before, after);
  const [rowsBefore, rowsAfter] = [before.budgetRows!, after.budgetRows!] as const;
  return [
    ...answerProblems(small).map((problem) => `small: ${problem}`),
    ...answerProblems(large).map((problem) => `large: ${problem}`),
    ...(growth ? [`the rest: ${growth}`] : []),
    ...statementGrowth(small, large),
    ...(rowsAfter > rowsBefore + ROW_SLACK
      ? [`the rest: rows ${rowsBefore} -> ${rowsAfter} (limit +${ROW_SLACK})`]
      : []),
  ];
}
