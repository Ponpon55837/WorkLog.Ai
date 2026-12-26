// The scale gate of a read whose answer grows with the data (packages/storage/bench/lib/answer-costs.mjs): steps by what
// one counted thing costs, rows by what the fact tables hold. The wrong versions these tests are written against do the
// work a real read did when each was planted in it: a walk of the whole project, 2 steps more a row (another seek), 80
// more a row (a JSON expansion), a filter left out, the statement run twice, and an answer wrong by one.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  casesWithoutAnswers,
  judgeAnswer,
  judgeAnswers,
  readAnswerCosts,
  statementWork,
  type AnswerCost,
  type AnswerMeasurement,
} from "../../packages/storage/bench/lib/answer-costs.mjs";
import type { ScaleCase } from "../../packages/storage/bench/lib/scale-gates.mjs";
import { toleranceOf } from "../../packages/storage/bench/lib/work-gates.mjs";

const read = (path: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../packages/storage/bench/${path}`, import.meta.url)), "utf8"));
const tolerance = toleranceOf(read("work-baseline.json"));

const PROJECT = 1_000;
const cost: AnswerCost = {
  gates: { growth: { issue: "#1", reason: "test" }, rows: { issue: "#1", reason: "test" } },
  statements: [
    {
      statement: "Sessions of the file",
      match: ["SELECT id", "FROM paths"],
      perRow: [{ fact: "sessions", steps: 22, counted: "rows" }],
      fixedSteps: 15,
      reason: "test",
    },
  ],
};
/** The right read of an answer of `sessions`, with what a wrong one does on top. */
const measured = (
  sessions: number,
  wrong: { steps?: number; rows?: number; executions?: number; answered?: number } = {},
  shape = "case",
): AnswerMeasurement => ({
  shape,
  facts: { sessions },
  answered: { sessions: sessions + (wrong.answered ?? 0) },
  statements: [
    {
      statement: "Sessions of the file",
      executions: 1 + (wrong.executions ?? 0),
      vmSteps: 22 * sessions + 15 + (wrong.steps ?? 0),
      rows: sessions + (wrong.rows ?? 0),
      aggregatedRows: 0,
    },
  ],
});
const judge = (measurement: AnswerMeasurement) => judgeAnswer("path", "M", cost, measurement, tolerance);

describe("the cost of an answer", () => {
  it.each([0, 1, 10, PROJECT])("passes the right read of an answer of %i", (sessions) => {
    expect(judge(measured(sessions))).toMatchObject({ outcome: "pass", facts: { sessions } });
  });

  it("passes a read that did not run its statement for an empty answer, and only for that", () => {
    const skipped = (sessions: number): AnswerMeasurement => ({
      ...measured(sessions),
      statements: [{ statement: "Sessions of the file", executions: 0, vmSteps: 0, rows: 0, aggregatedRows: 0 }],
    });
    expect(judge(skipped(0)).outcome).toBe("pass");
    expect(judge(skipped(1)).detail).toContain("ran 0 times, not 1");
  });

  it.each([
    ["walks the whole project", (a: number) => measured(a, { steps: 3 * PROJECT }), [0, 1, 100, PROJECT]],
    ["seeks once more a row", (a: number) => measured(a, { steps: 2 * a }), [100, PROJECT]],
    ["expands a JSON a row", (a: number) => measured(a, { steps: 80 * a }), [1, 100, PROJECT]],
    ["leaves a filter out", (a: number) => measured(a, { steps: 22, rows: 1 }), [0, 1, 100, PROJECT]],
    [
      "runs the statement twice",
      (a: number) => measured(a, { steps: 22 * a + 15, rows: a, executions: 1 }),
      [0, 1, 100, PROJECT],
    ],
    ["answers wrong by one", (a: number) => measured(a, { answered: -1 }), [1, 100, PROJECT]],
  ])("fails a read that %s", (_name, wrong, sizes) => {
    for (const size of sizes) expect(judge(wrong(size)).outcome, `an answer of ${size}`).toBe("fail");
  });

  it("does less work than the answer costs: a fall is a failure too, so the numbers stay true", () => {
    expect(judge(measured(PROJECT, { steps: -3 * PROJECT })).detail).toContain("VM steps 19015");
  });

  it("holds a statement run once per listed thing to that many runs", () => {
    const perFile: AnswerCost = {
      ...cost,
      statements: [{ ...cost.statements[0]!, executions: "files" }],
    };
    const runs = (executions: number) =>
      judgeAnswer(
        "path",
        "M",
        perFile,
        { ...measured(10, { executions: executions - 1 }), facts: { sessions: 10, files: 3 } },
        tolerance,
      ).outcome;
    expect(runs(3)).toBe("pass");
    expect(runs(1)).toBe("fail");
  });

  it("does not judge steps on a Node that counts none", () => {
    const { vmSteps: _none, ...work } = measured(10).statements[0]!;
    expect(judge({ ...measured(10), statements: [work] }).outcome).toBe("pass");
  });

  it("refuses a fact nobody counted", () => {
    expect(() => judge({ ...measured(1), facts: {} })).toThrow('No fact "sessions"');
  });
});

describe("the statements of an answer", () => {
  const work = { executions: 1, vmSteps: 37, rows: 1, aggregatedRows: 0 };

  it("are found by every fragment of their match", () => {
    const bySql = new Map([
      ["SELECT id FROM paths WHERE x", work],
      ["SELECT id FROM sessions", { ...work, vmSteps: 9 }],
    ]);
    expect(statementWork(cost, bySql)).toEqual([{ statement: "Sessions of the file", ...work }]);
  });

  it("have no work when none ran, and are refused when two fit", () => {
    expect(statementWork(cost, new Map())[0]).toMatchObject({ executions: 0, vmSteps: 0 });
    const two = new Map([
      ["SELECT id FROM paths WHERE x", work],
      ["SELECT id FROM paths WHERE y", work],
    ]);
    expect(() => statementWork(cost, two)).toThrow("names 2 statements");
  });
});

describe("the answers of a run", () => {
  const entry = (answer: number, rest: number): ScaleCase => ({
    name: "path",
    statements: 4,
    vmSteps: 22 * answer + 15 + rest,
    rows: answer + 5,
    aggregatedRows: 0,
  });
  const run = (small: [number, number], big: [number, number]) => ({
    S: { cases: [entry(...small)], answers: { path: [measured(small[0])] } },
    M: { cases: [entry(...big)], answers: { path: [measured(big[0])] } },
  });

  it("pass, with the rest held to the growth formulas", () => {
    const { failures, verdicts, rests } = judgeAnswers(run([10, 900], [900, 1_000]), ["S", "M"], {
      costs: { path: cost },
      tolerance,
    });
    expect(failures).toEqual([]);
    expect(verdicts.map(({ tier, outcome }) => [tier, outcome])).toEqual([
      ["S", "pass"],
      ["M", "pass"],
    ]);
    expect(rests).toEqual([
      { name: "path", gate: "growth", tier: "M", outcome: "pass" },
      { name: "path", gate: "rows", tier: "M", outcome: "pass" },
    ]);
  });

  it("say so when the rest grows: its cost does not cover it", () => {
    const { rests } = judgeAnswers(run([10, 900], [900, 9_000]), ["S", "M"], { costs: { path: cost }, tolerance });
    expect(rests[0]).toMatchObject({
      gate: "growth",
      outcome: "fail",
      detail: expect.stringContaining("VM steps 900"),
    });
  });

  it("fail when a listed case was measured without its answer, and owe nothing for a case the run left out", () => {
    const results = run([10, 900], [900, 900]);
    results.M.answers = {} as never;
    expect(judgeAnswers(results, ["S", "M"], { costs: { path: cost }, tolerance }).failures).toEqual([
      expect.stringContaining("was not measured at M"),
    ]);
    expect(judgeAnswers(results, ["S", "M"], { costs: { other: cost }, tolerance }).verdicts).toEqual([]);
  });

  it("leave a gate's raw work alone while a known violation holds it, and take the answer out after it retires", () => {
    const { cases, answers } = run([10, 900], [900, 900]).M;
    const known = (gates: string[]) => ({ path: gates.map((gate) => ({ gate })) }) as never;
    expect(casesWithoutAnswers(cases, answers, { path: cost }, known(["growth", "rows"]))).toEqual(cases);
    expect(casesWithoutAnswers(cases, answers, { path: cost }, known(["rows"]))[0]).toMatchObject({
      statements: 3,
      vmSteps: 900,
      rows: 905,
    });
    expect(casesWithoutAnswers(cases, answers, { path: cost }, known([]))[0]).toMatchObject({ rows: 5 });
  });
});

describe("scale-answer-costs.json", () => {
  const costs = readAnswerCosts();

  it("lists the approved gates and no other", () => {
    expect(
      Object.entries(costs).flatMap(([name, { gates }]) => Object.keys(gates).map((gate) => [name, gate])),
    ).toEqual([
      ["graph (first page)", "growth"],
      ["graph (path search)", "rows"],
      ["fileHistory (hot file)", "growth"],
      ["hotspots (date range)", "growth"],
      ["hotspots (date range)", "rows"],
      ["sessions.list (query)", "growth"],
      ["relatedWork", "growth"],
      ["relatedWork", "rows"],
      ["recall", "growth"],
      ["recall", "rows"],
    ]);
  });

  it("names cases of scale-cases.json, with an issue and a reason for each gate and a reason for each statement", () => {
    const cases = (read("scale-cases.json") as Array<{ name: string }>).map(({ name }) => name);
    for (const [name, { gates, statements }] of Object.entries(costs)) {
      expect(cases).toContain(name);
      for (const gate of Object.values(gates)) {
        expect(gate.issue).toMatch(/^#\d+$/);
        expect(gate.reason).not.toBe("");
      }
      for (const { statement, reason } of statements)
        expect(reason.length, `${name}: ${statement}`).toBeGreaterThan(20);
    }
  });
});
