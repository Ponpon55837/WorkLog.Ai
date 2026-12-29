// The register of what each answer costs (packages/storage/bench/scale-answer-costs.json) and the violations it retired.
// Every recorded statement is given the work its formula says, and then the work of a wrong read: one row more, one step
// more for each thing, one run more. The bounds that are no equation (bytes, a budget) have their own wrong versions.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  answerCostProblems,
  casesWithoutAnswers,
  expectedSteps,
  judgeAnswer,
  readAnswerCosts,
  type AnswerCost,
  type AnswerMeasurement,
} from "../../packages/storage/bench/lib/answer-costs.mjs";
import type { ScaleCase } from "../../packages/storage/bench/lib/scale-gates.mjs";
import {
  liveViolations,
  readKnownViolations,
  scopeOf,
  toleranceOf,
  type KnownViolations,
} from "../../packages/storage/bench/lib/work-gates.mjs";

type StatementCost = AnswerCost["statements"][number];
type Work = Omit<AnswerMeasurement["statements"][number], "statement">;

const text = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../packages/storage/bench/${name}`, import.meta.url)), "utf8");
const tolerance = toleranceOf(JSON.parse(text("work-baseline.json")));
const { costs } = readAnswerCosts({ node: "v26.15.1", sqlite: "3.54.1" });

/** Enough of each thing that one step more for each is past the fixed tolerance. */
const MANY = 60;

/** The facts of an answer that holds `MANY` of everything the statement is charged for. */
const factsOf = ({ perRow, executions }: StatementCost) =>
  Object.fromEntries(
    [...perRow.map(({ fact }) => fact), ...(executions ? [executions] : [])].map((fact) => [fact, MANY]),
  );

/** The work the formula gives that answer. */
function rightWork(cost: StatementCost): Work {
  const facts = factsOf(cost);
  const counted = (count: "rows" | "aggregatedRows") =>
    cost.perRow.filter((term) => term.counted === count).length * MANY;
  return {
    executions: cost.executions ? MANY : 1,
    vmSteps: expectedSteps(cost, facts),
    rows: counted("rows"),
    aggregatedRows: counted("aggregatedRows"),
    bytes: cost.perRow.reduce((sum, { bytes = 0 }) => sum + bytes * MANY, 0),
  };
}

/** What judging the statement says of a read that did `wrong` on top of the right work. */
const judged = (cost: StatementCost, wrong: Partial<Work> = {}) => {
  const right = rightWork(cost);
  const work = Object.fromEntries(
    Object.entries(right).map(([name, value]) => [name, value + (wrong[name as keyof Work] ?? 0)]),
  ) as unknown as Work;
  const statements = [{ statement: cost.statement, ...work }];
  const measured = { shape: "case", facts: factsOf(cost), answered: {}, statements };
  return judgeAnswer("case", "M", { gates: {}, statements: [cost] }, measured, tolerance);
};

const statements = Object.entries(costs).flatMap(([name, cost]) =>
  cost.statements.map((statement) => ({ name: `${name}: ${statement.statement}`, statement })),
);

describe("every recorded statement", () => {
  it.each(statements)("$name: passes its own work and fails a wrong read's", ({ statement }) => {
    expect(judged(statement).detail).toBeUndefined();
    expect(judged(statement, { executions: 1 }).detail).toContain("times, not");
    for (const { fact } of statement.perRow)
      expect(judged(statement, { vmSteps: factsOf(statement)[fact]! }).detail, `a step more per ${fact}`).toContain(
        "VM steps",
      );
    for (const count of ["rows", "aggregatedRows"] as const)
      if (statement.perRow.some(({ counted }) => counted === count))
        expect(judged(statement, { [count]: 1 }).detail, `one more of ${count}`).toContain(count);
    if (statement.perRow.some(({ bytes }) => bytes !== undefined))
      expect(judged(statement, { bytes: 1 }).detail).toContain("returns at most");
  });

  it("says why one thing costs more than 4 steps, or the statement more than 100 besides", () => {
    const dear = statements.filter(
      ({ statement }) => statement.fixedSteps > 100 || statement.perRow.some(({ steps }) => steps > 4),
    );
    expect(dear.filter(({ statement }) => statement.reason.length < 60).map(({ name }) => name)).toEqual([]);
  });
});

describe("a budget beside a formula", () => {
  const cost: AnswerCost = {
    gates: { budget: { issue: "#1", reason: "test" } },
    statements: [
      {
        statement: "compared paths",
        match: ["FROM paths"],
        perRow: [{ fact: "paths", steps: 3, counted: "rows", bytes: 10 }],
        fixedSteps: 5,
        reason: "test",
      },
      {
        statement: "a count",
        match: ["FROM work"],
        perRow: [{ fact: "paths", steps: 2 }],
        fixedSteps: 5,
        reason: "test",
      },
    ],
  };
  const entry: ScaleCase = {
    name: "path",
    budget: "page",
    statements: 4,
    vmSteps: 900,
    rows: 1_020,
    aggregatedRows: 0,
    budgetRows: 1_020,
    bytes: 9_500,
  };
  const answers = {
    path: [
      {
        shape: "case",
        facts: { paths: 1_000 },
        answered: {},
        statements: [
          { statement: "compared paths", executions: 1, vmSteps: 3_005, rows: 1_000, aggregatedRows: 0, bytes: 9_000 },
          { statement: "a count", executions: 1, vmSteps: 2_005, rows: 7, aggregatedRows: 0, bytes: 70 },
        ],
      },
    ],
  };
  const rest = (known: string[]) =>
    casesWithoutAnswers([entry], answers, { path: cost }, {
      path: known.map((gate) => ({ gate })),
    } as unknown as KnownViolations)[0];

  it("holds the rest of the case: only the rows and bytes a formula holds leave it", () => {
    expect(rest([])).toMatchObject({ budgetRows: 20, bytes: 500, rows: 1_020, statements: 4, vmSteps: 900 });
  });

  it("holds the whole case while a known violation excuses it", () => {
    expect(rest(["budget"])).toEqual(entry);
  });
});

describe("a tier without the things a statement counts", () => {
  const counting: AnswerCost = {
    gates: {},
    statements: [
      {
        statement: "a count",
        match: [],
        perRow: [{ fact: "things", steps: 3 }],
        fixedSteps: 5,
        reason: "test",
      },
    ],
  };
  const shapes = (things: number[]): AnswerMeasurement[] =>
    things.map((count, index) => ({
      shape: `shape ${index}`,
      facts: { things: count },
      answered: {},
      statements: [
        {
          statement: "a count",
          executions: count > 0 ? 1 : 0,
          vmSteps: count > 0 ? 3 * count + 5 : 0,
          rows: 0,
          aggregatedRows: 0,
          bytes: 0,
        },
      ],
    }));

  it("has no number to settle, and one with a few of them has", () => {
    expect(answerCostProblems(counting, shapes([0, 0, 0]))).toEqual([]);
    expect(answerCostProblems(counting, shapes([0, 0, 9]))).toHaveLength(1);
    expect(answerCostProblems(counting, shapes([4, 7, 9]))).toEqual([]);
  });
});

describe("scale-known-violations.json at the end of phase 3", () => {
  const register = readKnownViolations(text("scale-known-violations.json"));
  /** The live excuses for a gate that a formula holds, and those that end with phase 3. */
  const leftovers = (known: KnownViolations) =>
    Object.entries(liveViolations(known)).flatMap(([name, entries]) =>
      entries
        .filter((entry) => Object.hasOwn(costs[name]?.gates ?? {}, entry.gate) || scopeOf(entry).phase === 3)
        .map(({ gate }) => `${name}: ${gate}`),
    );

  it("excuses no gate a formula holds, and leaves one entry, of phase 4", () => {
    expect(leftovers(register)).toEqual([]);
    const live = Object.entries(liveViolations(register)).flatMap(([name, entries]) =>
      entries.map((entry) => [name, entry.gate, scopeOf(entry).phase]),
    );
    expect(live).toEqual([["session.detail", "budget", 4]]);
  });

  it("shows every retired entry that is put back", () => {
    for (const [name, entries] of Object.entries(register))
      for (const [index, entry] of entries.entries()) {
        if (!Object.hasOwn(costs[name]?.gates ?? {}, entry.gate)) continue;
        const back = structuredClone(register);
        for (const log of Object.values(back[name]![index]!.at ?? {})) log.pop();
        expect(leftovers(back)).toEqual([`${name}: ${entry.gate}`]);
      }
  });
});
