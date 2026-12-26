import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { repositoryTolerance, toleranceBand, workGrowth } from "./work-gates.mjs";
import { ROW_GROWTH_FACTOR, ROW_GROWTH_SLACK } from "./scale-gates.mjs";

/*
 * The scale gates for a read whose answer grows with the data (docs/testing.md, "規模基準", "每筆固定步數"). A growth
 * formula (big <= 1.25 x small) assumes an answer of one size; an exact total has to visit what it counts. For the
 * statements listed in scale-answer-costs.json the gate is what one counted thing costs. With A_i the numbers of things
 * the answer is made of, counted from the fact tables (lib/answer-facts.mjs), and k_i, c the recorded steps:
 *
 *   | steps - (sum of k_i x A_i + c) | <= the ledgers' tolerance (toleranceBand)
 *   rows returned = A_i, rows aggregated = A_j       for the things the entry says are counted there, exactly
 *   executions = 1, or the listed fact               and 0 is allowed only when every A_i is 0
 *
 * The rest of the case, without those statements, keeps the growth formulas as they are.
 */

/**
 * @typedef {import("./work-gates.mjs").Tolerance} Tolerance
 * @typedef {import("./work-gates.mjs").KnownViolations} KnownViolations
 * @typedef {import("./scale-gates.mjs").ScaleCase} ScaleCase
 * @typedef {import("./answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {"growth" | "rows"} AnswerGate
 * @typedef {{ executions: number, vmSteps?: number, rows: number, aggregatedRows: number }} StatementWork
 * @typedef {{ fact: string, steps: number, counted?: "rows" | "aggregatedRows" }} AnswerTerm one kind of thing: `steps` per one of it, and the count of the probe that must equal it
 * @typedef {{ statement: string, match: string[], executions?: string, perRow: AnswerTerm[], fixedSteps: number, reason: string }} StatementCost
 * @typedef {{ gates: Partial<Record<AnswerGate, { issue: string, reason: string }>>, statements: StatementCost[] }} AnswerCost
 * @typedef {Record<string, AnswerCost>} AnswerCosts
 * @typedef {{ shape: string, facts: AnswerFacts, answered: AnswerFacts, statements: Array<StatementWork & { statement: string }> }} AnswerMeasurement
 * @typedef {{ name: string, shape: string, tier: string, outcome: "pass" | "fail", rule: string, statements: Array<{ statement: string, steps?: number, expected: number }>, facts: AnswerFacts, detail?: string }} AnswerVerdict
 * @typedef {{ name: string, gate: AnswerGate, tier: string, outcome: "pass" | "fail", detail?: string }} RestVerdict
 */

const COSTS_FILE = fileURLToPath(new URL("../scale-answer-costs.json", import.meta.url));

/** The shape of a measurement that is the scale case itself. */
export const CASE_SHAPE = "case";

/** What each gate of a case takes out of its work when the answer's own statements are judged by their cost. */
const TAKEN_BY_GATE = /** @type {const} */ ({ growth: ["statements", "vmSteps"], rows: ["rows"] });

/** @returns {AnswerCosts} */
export function readAnswerCosts() {
  return JSON.parse(readFileSync(COSTS_FILE, "utf8"));
}

/**
 * The work of each listed statement in one probed run, by the fragments that name it: a statement that did not run has
 * no work, and fragments that fit two statements name neither.
 * @param {AnswerCost} cost
 * @param {Map<string, StatementWork>} bySql
 * @returns {AnswerMeasurement["statements"]}
 */
export function statementWork(cost, bySql) {
  return cost.statements.map(({ statement, match }) => {
    const found = [...bySql].filter(([sql]) => match.every((fragment) => sql.includes(fragment)));
    if (found.length > 1) throw new Error(`"${statement}" names ${found.length} statements; make its match narrower.`);
    const { executions, vmSteps, rows, aggregatedRows } = found[0]?.[1] ?? {
      executions: 0,
      vmSteps: 0,
      rows: 0,
      aggregatedRows: 0,
    };
    return { statement, executions, vmSteps, rows, aggregatedRows };
  });
}

/**
 * The number of a kind of thing in an answer.
 * @param {AnswerFacts} facts
 * @param {string} name
 * @returns {number}
 */
function factOf(facts, name) {
  const value = facts[name];
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`No fact "${name}" was counted (${String(value)}).`);
  return value;
}

/**
 * The steps the formula gives a statement for an answer of this size.
 * @param {StatementCost} cost
 * @param {AnswerFacts} facts
 * @returns {number}
 */
export function expectedSteps(cost, facts) {
  return Math.round(cost.perRow.reduce((sum, term) => sum + term.steps * factOf(facts, term.fact), cost.fixedSteps));
}

/**
 * Why a statement did other work than its answer costs.
 * @param {StatementCost} cost
 * @param {AnswerFacts} facts
 * @param {StatementWork} work
 * @param {Tolerance} tolerance
 * @returns {string[]}
 */
export function statementProblems(cost, facts, work, tolerance) {
  const empty = cost.perRow.every((term) => factOf(facts, term.fact) === 0);
  if (work.executions === 0 && empty) return [];
  const problems = [];
  const executions = cost.executions === undefined ? 1 : factOf(facts, cost.executions);
  if (work.executions !== executions) problems.push(`ran ${work.executions} times, not ${executions}`);
  for (const { fact, counted } of cost.perRow)
    if (counted && work[counted] !== factOf(facts, fact))
      problems.push(`${counted} ${work[counted]}, but the facts hold ${factOf(facts, fact)} ${fact}`);
  const expected = expectedSteps(cost, facts);
  const { low, high } = toleranceBand("vmSteps", expected, tolerance);
  if (work.vmSteps !== undefined && (work.vmSteps < low || work.vmSteps > high))
    problems.push(`VM steps ${work.vmSteps}, but its answer costs ${expected} (allowed ${low} to ${high})`);
  return problems.map((problem) => `${cost.statement}: ${problem}`);
}

/**
 * Judges one shape of a read: each listed statement by its cost, and what the read itself says it counted by the facts.
 * @param {string} name
 * @param {string} tier
 * @param {AnswerCost} cost
 * @param {AnswerMeasurement} measured
 * @param {Tolerance} tolerance
 * @returns {AnswerVerdict}
 */
export function judgeAnswer(name, tier, cost, measured, tolerance) {
  const { shape, facts, answered } = measured;
  const problems = cost.statements.flatMap((statement, index) =>
    statementProblems(statement, facts, measured.statements[index], tolerance),
  );
  for (const [fact, value] of Object.entries(answered))
    if (value !== factOf(facts, fact))
      problems.push(`the read answered ${value} ${fact}, but the facts hold ${factOf(facts, fact)}`);
  return {
    name,
    shape,
    tier,
    outcome: problems.length > 0 ? "fail" : "pass",
    rule: ruleOf(cost),
    statements: cost.statements.map((statement, index) => ({
      statement: statement.statement,
      steps: measured.statements[index].vmSteps,
      expected: expectedSteps(statement, facts),
    })),
    facts,
    ...(problems.length > 0 ? { detail: problems.join("; ") } : {}),
  };
}

/**
 * The formula of a case, as the report shows it.
 * @param {AnswerCost} cost
 * @returns {string}
 */
function ruleOf(cost) {
  return cost.statements
    .map(
      ({ statement, perRow, fixedSteps }) =>
        `${statement}: ${perRow.map(({ fact, steps }) => `${steps} x ${fact}`).join(" + ")} + ${fixedSteps}`,
    )
    .join("; ");
}

/**
 * A case's work without what `gate` leaves to the answer's cost.
 * @param {ScaleCase} entry
 * @param {AnswerMeasurement} measured
 * @param {AnswerGate} gate
 * @returns {ScaleCase}
 */
export function withoutAnswer(entry, measured, gate) {
  const taken = { statements: 0, vmSteps: 0, rows: 0 };
  for (const { executions, vmSteps = 0, rows } of measured.statements) {
    taken.statements += executions;
    taken.vmSteps += vmSteps;
    taken.rows += rows;
  }
  const rest = { ...entry };
  for (const field of TAKEN_BY_GATE[gate]) if (rest[field] !== undefined) rest[field] -= taken[field];
  return rest;
}

/**
 * Judges the rest of a case at a tier against S by the gate's own growth formula.
 * @param {string} name
 * @param {AnswerGate} gate
 * @param {string} tier
 * @param {ScaleCase} small the rest at S
 * @param {ScaleCase} big the rest at the tier
 * @returns {RestVerdict}
 */
export function judgeRest(name, gate, tier, small, big) {
  const rowLimit = small.rows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK;
  const grownRows = big.rows > rowLimit ? `rows ${small.rows} at S, ${big.rows} at ${tier}` : undefined;
  const detail = gate === "growth" ? workGrowth(small, big) : grownRows;
  return { name, gate, tier, outcome: detail ? "fail" : "pass", ...(detail ? { detail } : {}) };
}

/**
 * Whether a gate of a case is still excused as a known violation: its raw work is then held to the recorded ceiling, and
 * the answer's cost takes the gate over once the violation is retired.
 * @param {KnownViolations} known
 * @param {string} name
 * @param {string} gate
 * @returns {boolean}
 */
const isExcused = (known, name, gate) => (known[name] ?? []).some((entry) => entry.gate === gate);

/**
 * The cases as the growth formulas read them: without the answer's own statements at each gate that is no longer an
 * excused violation. Every other case is itself.
 * @param {ScaleCase[]} cases
 * @param {Record<string, AnswerMeasurement[]>} answers
 * @param {AnswerCosts} costs
 * @param {KnownViolations} known
 * @returns {ScaleCase[]}
 */
export function casesWithoutAnswers(cases, answers, costs, known) {
  return cases.map((entry) => {
    const gates = /** @type {AnswerGate[]} */ (Object.keys(costs[entry.name]?.gates ?? {}));
    const measured = answers[entry.name]?.find(({ shape }) => shape === CASE_SHAPE);
    if (!measured) return entry;
    return gates
      .filter((gate) => !isExcused(known, entry.name, gate))
      .reduce((rest, gate) => withoutAnswer(rest, measured, gate), entry);
  });
}

/**
 * Judges every listed case of a run: each shape at each tier by its cost, and the rest of the case at each tier above S.
 * A listed case that was measured without its answer is a failure, as a gate nobody judged.
 * @param {Record<string, { cases: ScaleCase[], answers: Record<string, AnswerMeasurement[]> }>} results
 * @param {string[]} tiers
 * @param {{ costs: AnswerCosts, tolerance?: Tolerance }} options
 * @returns {{ failures: string[], verdicts: AnswerVerdict[], rests: RestVerdict[] }}
 */
export function judgeAnswers(results, tiers, { costs, tolerance = repositoryTolerance() }) {
  /** @type {string[]} */
  const failures = [];
  /** @type {AnswerVerdict[]} */
  const verdicts = [];
  /** @type {RestVerdict[]} */
  const rests = [];
  const restAt = (/** @type {string} */ tier, /** @type {string} */ name, /** @type {AnswerGate} */ gate) => {
    const entry = results[tier]?.cases.find((candidate) => candidate.name === name);
    const measured = results[tier]?.answers[name]?.find(({ shape }) => shape === CASE_SHAPE);
    return entry && measured ? withoutAnswer(entry, measured, gate) : undefined;
  };
  for (const [name, cost] of Object.entries(costs))
    for (const tier of tiers) {
      if (!results[tier].cases.some((entry) => entry.name === name)) continue;
      const measured = results[tier].answers[name] ?? [];
      if (!measured.some(({ shape }) => shape === CASE_SHAPE))
        failures.push(`${name}: scale-answer-costs.json lists it, but its answer was not measured at ${tier}`);
      verdicts.push(...measured.map((shape) => judgeAnswer(name, tier, cost, shape, tolerance)));
      for (const gate of /** @type {AnswerGate[]} */ (Object.keys(cost.gates))) {
        const small = tier === "S" ? undefined : restAt("S", name, gate);
        const big = restAt(tier, name, gate);
        if (small && big) rests.push(judgeRest(name, gate, tier, small, big));
      }
    }
  for (const { name, shape, tier, detail } of verdicts)
    if (detail) failures.push(`${name} (${shape}) at ${tier}: the answer's cost failed (${detail})`);
  return { failures, verdicts, rests };
}
