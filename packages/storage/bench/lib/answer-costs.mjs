import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { MEASURED_WITH, engineProblem, repositoryTolerance, workGrowth } from "./work-gates.mjs";
import { ROW_GROWTH_FACTOR, ROW_GROWTH_SLACK } from "./scale-gates.mjs";

/*
 * The scale gates for a read whose answer grows with the data (docs/testing.md, "規模基準", "每筆固定步數"). A growth
 * formula (big <= 1.25 x small) assumes an answer of one size; an exact total has to visit what it counts. For the
 * statements listed in scale-answer-costs.json the gate is what one counted thing costs. With A_i the numbers of things
 * the answer is made of, counted from the fact tables (lib/answer-facts.mjs), and k_i, c the recorded steps:
 *
 *   | steps - (sum of k_i x A_i + c) | <= the fixed steps of the ledgers' tolerance, whatever the size of the answer
 *   rows returned, rows aggregated = the sum of the A_i the entry says are counted there, exactly
 *   bytes returned <= the sum of b_i x A_i, where the entry gives a b_i, + the entry's fixed bytes
 *   executions = 1, or the listed fact               and 0 is allowed only when every A_i is 0
 *
 * The k_i and c are whole numbers, and the measured shapes leave no other choice of them (answerCostProblems). The rest
 * of the case keeps the growth formulas as they are; what leaves it is a quantity that one of these equations holds.
 */

/**
 * @typedef {import("./work-gates.mjs").Tolerance} Tolerance
 * @typedef {import("./work-gates.mjs").KnownViolations} KnownViolations
 * @typedef {import("./scale-gates.mjs").ScaleCase} ScaleCase
 * @typedef {import("./answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {"growth" | "rows" | "aggregated" | "budget"} AnswerGate
 * @typedef {{ executions: number, vmSteps?: number, rows: number, aggregatedRows: number, bytes?: number }} StatementWork
 * @typedef {{ fact: string, steps: number, counted?: "rows" | "aggregatedRows", bytes?: number }} AnswerTerm one kind of thing: `steps` per one of it, the count of the probe it is part of, and the most bytes one of it returns
 * @typedef {{ statement: string, match: string[], executions?: string, perRow: AnswerTerm[], fixedSteps: number, fixedBytes?: number, reason: string }} StatementCost
 * @typedef {{ gates: Partial<Record<AnswerGate, { issue: string, reason: string }>>, statements: StatementCost[] }} AnswerCost
 * @typedef {Record<string, AnswerCost>} AnswerCosts
 * @typedef {{ shape: string, facts: AnswerFacts, answered: AnswerFacts, statements: Array<StatementWork & { statement: string }> }} AnswerMeasurement
 * @typedef {{ name: string, shape: string, tier: string, outcome: "pass" | "fail", rule: string, statements: Array<{ statement: string, steps?: number, expected: number }>, facts: AnswerFacts, detail?: string }} AnswerVerdict
 * @typedef {{ name: string, gate: AnswerGate, tier: string, outcome: "pass" | "fail", detail?: string }} RestVerdict
 * @typedef {Exclude<AnswerGate, "budget">} ComparedGate a gate that compares a tier with S
 */

const COSTS_FILE = fileURLToPath(new URL("../scale-answer-costs.json", import.meta.url));

/** The shape of a measurement that is the scale case itself. */
export const CASE_SHAPE = "case";

/** The count each gate of a case compares, beside growth, which compares executions and steps. */
const COUNT_OF_GATE = /** @type {const} */ ({ rows: "rows", aggregated: "aggregatedRows" });

/**
 * The recorded costs, and why this engine cannot be judged by them: steps follow the Node and SQLite that ran them.
 * @param {import("./work-gates.mjs").Engine} now
 * @returns {{ costs: AnswerCosts, engineMismatch?: string }}
 */
export function readAnswerCosts(now) {
  const { [MEASURED_WITH]: events, ...costs } = JSON.parse(readFileSync(COSTS_FILE, "utf8"));
  const mismatch = engineProblem({ [MEASURED_WITH]: events }, now);
  return { costs, ...(mismatch ? { engineMismatch: `scale-answer-costs.json: ${mismatch}` } : {}) };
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
    const { executions, vmSteps, rows, aggregatedRows, bytes } = found[0]?.[1] ?? {
      executions: 0,
      vmSteps: 0,
      rows: 0,
      aggregatedRows: 0,
      bytes: 0,
    };
    return { statement, executions, vmSteps, rows, aggregatedRows, bytes };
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
  return cost.perRow.reduce((sum, term) => sum + term.steps * factOf(facts, term.fact), cost.fixedSteps);
}

/**
 * The things whose number is one count of a statement; none when no equation holds that count.
 * @param {StatementCost} cost
 * @param {"rows" | "aggregatedRows"} count
 */
const countedIn = (cost, count) => cost.perRow.filter((term) => term.counted === count).map(({ fact }) => fact);

/**
 * The most bytes a statement may return for an answer of this size, or undefined when its bytes stay in the case.
 * @param {StatementCost} cost
 * @param {AnswerFacts} facts
 * @returns {number | undefined}
 */
function mostBytes(cost, facts) {
  const terms = cost.perRow.filter(({ bytes }) => bytes !== undefined);
  if (terms.length === 0) return undefined;
  return terms.reduce((sum, { fact, bytes = 0 }) => sum + bytes * factOf(facts, fact), cost.fixedBytes ?? 0);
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
  for (const count of Object.values(COUNT_OF_GATE)) {
    const names = countedIn(cost, count);
    const held = names.reduce((sum, name) => sum + factOf(facts, name), 0);
    if (names.length > 0 && work[count] !== held)
      problems.push(`${count} ${work[count]}, but the facts hold ${held} ${names.join(" + ")}`);
  }
  const expected = expectedSteps(cost, facts);
  const { slack } = tolerance.vmSteps;
  if (work.vmSteps !== undefined && Math.abs(work.vmSteps - expected) > slack)
    problems.push(`VM steps ${work.vmSteps}, but its answer costs ${expected} (allowed ${slack} either way)`);
  const most = mostBytes(cost, facts);
  const { bytes = Infinity } = work;
  if (most !== undefined && bytes > most) problems.push(`${bytes} bytes, but its answer returns at most ${most}`);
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
 * The number of independent rows of a matrix of whole numbers, exactly.
 * @param {number[][]} numbers
 * @returns {number}
 */
function rankOf(numbers) {
  let rows = numbers.map((row) => row.map(BigInt));
  let rank = 0;
  for (let column = 0; column < (numbers[0]?.length ?? 0); column += 1) {
    const pivot = rows.find((row) => row[column] !== 0n);
    if (pivot === undefined) continue;
    rank += 1;
    rows = rows
      .filter((row) => row !== pivot)
      .map((row) => row.map((value, index) => value * pivot[column] - pivot[index] * row[column]));
  }
  return rank;
}

/**
 * Why the recorded costs of a read are no count of its work: a number that is not whole is an average, and with too few
 * shapes, or shapes whose things grow together, other numbers fit the same measurements. A tier where no shape has any of the
 * things (a count a small project does not need) has nothing to settle; the tiers that have them do. O(shapes x things^2).
 * @param {AnswerCost} cost
 * @param {AnswerMeasurement[]} measured every shape of one tier
 * @returns {string[]}
 */
export function answerCostProblems(cost, measured) {
  return cost.statements.flatMap(({ statement, perRow, fixedSteps }, index) => {
    const problems = [...perRow, { fact: "(fixed)", steps: fixedSteps }]
      .filter(({ steps }) => !Number.isSafeInteger(steps))
      .map(({ fact, steps }) => `${statement}: ${steps} steps for ${fact} is not a whole number`);
    if (measured.every(({ facts }) => perRow.every(({ fact }) => factOf(facts, fact) === 0))) return problems;
    const shapes = measured
      .filter(({ statements }) => statements[index].executions > 0)
      .map(({ facts }) => [...perRow.map(({ fact }) => factOf(facts, fact)), 1]);
    const distinct = new Set(shapes.map(String)).size;
    const unknowns = perRow.length + 1;
    const rank = rankOf(shapes);
    if (rank < unknowns || distinct <= unknowns)
      problems.push(`${statement}: ${distinct} different shapes of rank ${rank} do not settle ${unknowns} numbers`);
    return problems;
  });
}

/**
 * What a case's budget counts without the rows and the bytes an equation holds to the facts.
 * @param {ScaleCase} rest
 * @param {StatementCost} cost
 * @param {StatementWork} work
 */
function leaveBudget(rest, cost, { bytes: returned = 0, ...work }) {
  for (const count of Object.values(COUNT_OF_GATE))
    if (rest.budgetRows !== undefined && countedIn(cost, count).length > 0) rest.budgetRows -= work[count];
  if (rest.bytes !== undefined && cost.perRow.some(({ bytes }) => bytes !== undefined)) rest.bytes -= returned;
}

/**
 * A case's work without what `gate` leaves to the answer's cost: the executions and steps of its statements, or the
 * rows of those whose rows an equation holds to the facts. A count that no equation holds stays in the case.
 * @param {ScaleCase} entry
 * @param {AnswerCost} cost
 * @param {AnswerMeasurement} measured
 * @param {AnswerGate} gate
 * @returns {ScaleCase}
 */
export function withoutAnswer(entry, cost, measured, gate) {
  const rest = { ...entry };
  for (const [index, work] of measured.statements.entries()) {
    const { executions, vmSteps = 0, ...counts } = work;
    if (gate === "budget") leaveBudget(rest, cost.statements[index], work);
    else if (gate === "growth") {
      rest.statements -= executions;
      if (rest.vmSteps !== undefined) rest.vmSteps -= vmSteps;
    } else {
      const count = COUNT_OF_GATE[gate];
      if (countedIn(cost.statements[index], count).length > 0) rest[count] -= counts[count];
    }
  }
  return rest;
}

/**
 * Judges the rest of a case at a tier against S by the gate's own growth formula.
 * @param {string} name
 * @param {ComparedGate} gate
 * @param {string} tier
 * @param {ScaleCase} small the rest at S
 * @param {ScaleCase} big the rest at the tier
 * @returns {RestVerdict}
 */
export function judgeRest(name, gate, tier, small, big) {
  const detail = gate === "growth" ? workGrowth(small, big) : countGrowth(COUNT_OF_GATE[gate], tier, small, big);
  return { name, gate, tier, outcome: detail ? "fail" : "pass", ...(detail ? { detail } : {}) };
}

/**
 * How a count of a case grew past the limit of the scale gates (evaluateScale), or undefined when it did not.
 * @param {"rows" | "aggregatedRows"} count
 * @param {string} tier
 * @param {ScaleCase} small
 * @param {ScaleCase} big
 */
function countGrowth(count, tier, small, big) {
  const limit = small[count] * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK;
  return big[count] > limit ? `${count} ${small[count]} at S, ${big[count]} at ${tier}` : undefined;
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
      .reduce((rest, gate) => withoutAnswer(rest, costs[entry.name], measured, gate), entry);
  });
}

/**
 * Judges every listed case of a run: whether its shapes settle the recorded numbers, each shape at each tier by its
 * cost, and the rest of the case at each tier above S.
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
    return entry && measured ? withoutAnswer(entry, costs[name], measured, gate) : undefined;
  };
  for (const [name, cost] of Object.entries(costs))
    for (const tier of tiers) {
      if (!results[tier].cases.some((entry) => entry.name === name)) continue;
      const measured = results[tier].answers[name] ?? [];
      if (!measured.some(({ shape }) => shape === CASE_SHAPE))
        failures.push(`${name}: scale-answer-costs.json lists it, but its answer was not measured at ${tier}`);
      else failures.push(...answerCostProblems(cost, measured).map((problem) => `${name} at ${tier}: ${problem}`));
      verdicts.push(...measured.map((shape) => judgeAnswer(name, tier, cost, shape, tolerance)));
      for (const gate of /** @type {AnswerGate[]} */ (Object.keys(cost.gates))) {
        // A budget compares no tier with S; evaluateScale holds the rest to it (casesWithoutAnswers).
        if (gate === "budget") continue;
        const small = tier === "S" ? undefined : restAt("S", name, gate);
        const big = restAt(tier, name, gate);
        if (small && big) rests.push(judgeRest(name, gate, tier, small, big));
      }
    }
  for (const { name, shape, tier, detail } of verdicts)
    if (detail) failures.push(`${name} (${shape}) at ${tier}: the answer's cost failed (${detail})`);
  return { failures, verdicts, rests };
}
