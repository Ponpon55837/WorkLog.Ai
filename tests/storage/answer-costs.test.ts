// The scale gate of a read whose answer grows with the data (packages/storage/bench/lib/answer-costs.mjs): steps by what
// one counted thing costs, rows by what the fact tables hold. The wrong versions these tests are written against do the
// work a real read did when each was planted in it: a walk of the whole project, 2 steps more a row (another seek), 80
// more a row (a JSON expansion), 1 step more a row, a filter left out, the statement run twice, and an answer wrong by one.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  answerCostProblems,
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
import { ANSWERS } from "../helpers/read-budget-answers.js";

/** The engine the recorded numbers were counted on (`(measuredWith)` of scale-answer-costs.json). */
const ENGINE = { node: "v26.15.1", sqlite: "3.54.1" };

const read = (path: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../packages/storage/bench/${path}`, import.meta.url)), "utf8"));
const tolerance = toleranceOf(read("work-baseline.json"));

const PROJECT = 1_000;
const rowsOf = (fact: string, steps: number) => ({ fact, steps, counted: "rows" as const });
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
    ["takes one step more a row", (a: number) => measured(a, { steps: a }), [51, 100, PROJECT]],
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

  it("holds the steps to the same few whatever the size of the answer", () => {
    for (const size of [10, PROJECT, 100 * PROJECT]) {
      expect(judge(measured(size, { steps: 50 })).outcome).toBe("pass");
      expect(judge(measured(size, { steps: 51 })).outcome).toBe("fail");
    }
  });

  it("holds a count to the sum of the things that make it up", () => {
    const both: AnswerCost = {
      ...cost,
      statements: [{ ...cost.statements[0]!, perRow: ["sessions", "knowledge"].map((fact) => rowsOf(fact, 22)) }],
    };
    const texts = (sessions: number, knowledge: number) =>
      judgeAnswer("recall", "M", both, { ...measured(10), facts: { sessions, knowledge }, answered: {} }, tolerance);
    expect(texts(6, 4).outcome).toBe("pass");
    expect(texts(6, 5).detail).toContain("rows 10, but the facts hold 11 sessions + knowledge");
  });

  it("does not judge steps on a Node that counts none", () => {
    const { vmSteps: _none, ...work } = measured(10).statements[0]!;
    expect(judge({ ...measured(10), statements: [work] }).outcome).toBe("pass");
  });

  it("refuses a fact nobody counted", () => {
    expect(() => judge({ ...measured(1), facts: {} })).toThrow('No fact "sessions"');
  });
});

describe("the recorded numbers of an answer", () => {
  const two = (steps: number, fixedSteps = 15): AnswerCost => ({
    ...cost,
    statements: [{ ...cost.statements[0]!, perRow: [rowsOf("sessions", 22), { fact: "items", steps }], fixedSteps }],
  });
  const shapes = (...facts: Array<[sessions: number, items: number]>) =>
    facts.map(([sessions, items]) => ({ ...measured(sessions), facts: { sessions, items } }));
  const independent = shapes([300, 131], [118, 44], [1, 0], [0, 0]);

  it("are whole numbers: an average is a kind of thing nobody listed", () => {
    expect(answerCostProblems(two(3), independent)).toEqual([]);
    expect(answerCostProblems(two(0.27), independent)).toEqual([expect.stringContaining("0.27 steps for items")]);
    expect(answerCostProblems(two(3, 48.5), independent)).toEqual([expect.stringContaining("48.5 steps for (fixed)")]);
  });

  it.each([
    ["as many shapes as numbers", shapes([300, 131], [118, 44], [0, 0]), "3 different shapes of rank 3"],
    ["one shape asked twice", shapes([300, 131], [118, 44], [0, 0], [0, 0]), "3 different shapes of rank 3"],
    ["things that grow together", shapes([300, 600], [118, 236], [7, 14], [0, 0]), "4 different shapes of rank 2"],
    ["a thing no shape has", shapes([300, 0], [118, 0], [7, 0], [0, 0]), "4 different shapes of rank 2"],
  ])("are not settled by %s", (_name, measurements, problem) => {
    expect(answerCostProblems(two(3), measurements)).toEqual([expect.stringContaining(problem)]);
  });

  it("are not settled by shapes the statement did not run in", () => {
    const skipped = independent.map((shape, index) =>
      index === 0 ? { ...shape, statements: [{ ...shape.statements[0]!, executions: 0 }] } : shape,
    );
    expect(answerCostProblems(two(3), skipped)).toEqual([expect.stringContaining("3 different shapes")]);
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
  const shapesOf = (answer: number) => [measured(answer), measured(1, {}, "one"), measured(0, {}, "none")];
  const entry = (answer: number, rest: number): ScaleCase => ({
    name: "path",
    statements: 4,
    vmSteps: 22 * answer + 15 + rest,
    rows: answer + 5,
    aggregatedRows: answer,
  });
  /** A tier's run, with the other shapes that settle the two recorded numbers. */
  const run = (small: [number, number], big: [number, number]) => ({
    S: { cases: [entry(...small)], answers: { path: shapesOf(small[0]) } },
    M: { cases: [entry(...big)], answers: { path: shapesOf(big[0]) } },
  });

  it("pass, with the rest held to the growth formulas", () => {
    const { failures, verdicts, rests } = judgeAnswers(run([10, 900], [900, 1_000]), ["S", "M"], {
      costs: { path: cost },
      tolerance,
    });
    expect(failures).toEqual([]);
    expect(verdicts.map(({ tier, shape, outcome }) => `${tier} ${shape} ${outcome}`)).toEqual([
      "S case pass",
      "S one pass",
      "S none pass",
      "M case pass",
      "M one pass",
      "M none pass",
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

  it("keep in the rest a count that no equation holds: only a fact that was checked leaves the growth formula", () => {
    const aggregated: AnswerCost = { ...cost, gates: { aggregated: { issue: "#1", reason: "test" } } };
    const pinned = structuredClone(aggregated);
    pinned.statements[0]!.perRow.push({ fact: "sessions", steps: 0, counted: "aggregatedRows" });
    const results = run([10, 900], [900, 900]);
    for (const { answers } of Object.values(results))
      for (const { facts, statements } of answers.path) statements[0]!.aggregatedRows = facts.sessions!;
    const restOf = (listed: AnswerCost) =>
      judgeAnswers(results, ["S", "M"], { costs: { path: listed }, tolerance }).rests;
    expect(restOf(aggregated)).toEqual([
      expect.objectContaining({ gate: "aggregated", outcome: "fail", detail: "aggregatedRows 10 at S, 900 at M" }),
    ]);
    expect(restOf(pinned)).toEqual([{ name: "path", gate: "aggregated", tier: "M", outcome: "pass" }]);
  });

  it("fail when the shapes do not settle the recorded numbers", () => {
    const results = run([10, 900], [900, 900]);
    results.M.answers.path.length = 1;
    expect(judgeAnswers(results, ["S", "M"], { costs: { path: cost }, tolerance }).failures).toEqual([
      expect.stringContaining("path at M: Sessions of the file: 1 different shapes of rank 1 do not settle 2 numbers"),
    ]);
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
  const { costs } = readAnswerCosts(ENGINE);

  it("holds for the Node and SQLite it was counted on, and says so on any other", () => {
    expect(readAnswerCosts(ENGINE).engineMismatch).toBeUndefined();
    for (const other of [
      { ...ENGINE, node: "v26.16.0" },
      { ...ENGINE, sqlite: "3.55.0" },
    ])
      expect(readAnswerCosts(other).engineMismatch).toMatch(/^scale-answer-costs.json: .*measured with Node v26.15.1/);
  });

  it("holds whole numbers only", () => {
    const steps = Object.values(costs).flatMap(({ statements }) =>
      statements.flatMap(({ perRow, fixedSteps }) => [fixedSteps, ...perRow.map((term) => term.steps)]),
    );
    expect(steps.filter((count) => !Number.isSafeInteger(count))).toEqual([]);
  });

  it("lists the approved gates and no other", () => {
    expect(
      Object.entries(costs).flatMap(([name, { gates }]) => Object.keys(gates).map((gate) => [name, gate])),
    ).toEqual([
      ["graph (first page)", "growth"],
      ["graph (first page)", "aggregated"],
      ["graph (path search)", "growth"],
      ["graph (path search)", "rows"],
      ["fileHistory (hot file)", "growth"],
      ["fileHistory (hot file)", "rows"],
      ["fileHistory (hot file)", "aggregated"],
      ["hotspots (date range)", "growth"],
      ["hotspots (date range)", "rows"],
      ["hotspots (date range)", "aggregated"],
      ["sessions.list (query)", "growth"],
      ["sessions.list (query)", "rows"],
      ["sessions.list (query)", "aggregated"],
      ["relatedWork", "growth"],
      ["relatedWork", "rows"],
      ["relatedWork", "aggregated"],
      ["recall", "growth"],
      ["recall", "rows"],
      ["recall", "aggregated"],
      ["sessions.list", "growth"],
      ["sessions.list", "aggregated"],
      ["sessions.list (page 40)", "growth"],
      ["sessions.list (page 40)", "aggregated"],
      ["sessions.list (all projects)", "growth"],
      ["sessions.list (all projects)", "aggregated"],
      ["sessions.cursor (all projects, voided only)", "growth"],
      ["sessions.cursor (all projects, rare Agent)", "growth"],
      ["agentReads.list", "growth"],
      ["agentReads.list", "aggregated"],
      ["dashboard.summary", "growth"],
      ["dashboard.summary", "aggregated"],
      ["outstanding.list", "growth"],
      ["outstanding.list", "aggregated"],
      ["session.detail", "growth"],
      ["session.detail", "budget"],
      ["knowledge.list", "growth"],
      ["knowledge.list", "aggregated"],
      ["knowledge.search.compact", "growth"],
      ["knowledge.search.compact", "aggregated"],
      ["knowledgePage.versionCount", "growth"],
      ["knowledgePage.versionCount", "aggregated"],
      ["knowledgePages.list", "growth"],
      ["knowledgePages.list", "rows"],
      ["timeline (month)", "growth"],
      ["timeline (month)", "aggregated"],
      ["timeline (month)", "rows"],
      ["timeline (year)", "growth"],
      ["timeline (year)", "aggregated"],
      ["report (year)", "growth"],
      ["report (year)", "rows"],
      ["report (year)", "aggregated"],
      ["agentReview.pending", "growth"],
      ["agentReview.pending", "rows"],
      ["knowledge.history", "growth"],
      ["knowledge.history", "budget"],
      ["candidates.context", "growth"],
      ["candidates.context", "aggregated"],
      ["attention", "growth"],
      ["attention", "rows"],
      ["getContext (task)", "growth"],
      ["getContext (task)", "rows"],
      ["getContext (task)", "aggregated"],
      ["finalizeSession (call): Knowledge that covers the changed files", "growth"],
      ["finalizeSession (call): Knowledge that covers the changed files", "rows"],
      ["finalizeSession (call): latest change of that Knowledge", "growth"],
      ["finalizeSession (call): related pending items", "growth"],
      ["finalizeSession (call): related pending items", "rows"],
      ["finalizeSession (call): related pending items' Session files", "growth"],
      ["finalizeSession (call): related pending items' Session files", "rows"],
      ["read budget: agentReads.list", "growth"],
      ["read budget: agentReads.list", "aggregated"],
      ["read budget: timeline", "growth"],
      ["read budget: timeline", "aggregated"],
      ["read budget: knowledge.list", "growth"],
      ["read budget: knowledge.list", "rows"],
      ["read budget: knowledge.history", "growth"],
    ]);
  });

  it.each([
    { name: "one step more a candidate", steps: 1, candidates: 0, runs: 0 },
    { name: "one candidate more", steps: 0, candidates: 1, runs: 0 },
    { name: "a second read", steps: 0, candidates: 0, runs: 1 },
  ])("fails a path search that weighs a project by $name", (wrong) => {
    const { statements, ...rest } = costs["graph (path search)"]!;
    const project = statements.filter(({ statement }) => statement === "candidates of the project");
    const outcome = ({ steps, candidates, runs }: { steps: number; candidates: number; runs: number }) => {
      const weighedCandidates = 176;
      const rows = weighedCandidates + candidates;
      const executions = 1 + runs;
      const work = {
        statement: "candidates of the project",
        executions,
        vmSteps: (5 + steps) * rows + 9 * executions,
        rows,
        aggregatedRows: 0,
      };
      const measurement = { shape: "case", facts: { weighedCandidates }, answered: {}, statements: [work] };
      return judgeAnswer("path", "M", { ...rest, statements: project }, measurement, tolerance).outcome;
    };
    expect(outcome({ steps: 0, candidates: 0, runs: 0 })).toBe("pass");
    expect(outcome(wrong)).toBe("fail");
  });

  it("names cases of scale-cases.json, with an issue and a reason for each gate and a reason for each statement", () => {
    const cases = [
      ...(read("scale-cases.json") as Array<{ name: string }>).map(({ name }) => name),
      ...Object.keys(ANSWERS).map((path) => `read budget: ${path}`),
    ];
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
