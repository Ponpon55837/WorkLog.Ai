import {
  GROWTH,
  JOB_TIERS,
  finalizeWorkGrowth,
  knownCeilingProblems,
  phaseEnded,
  repositoryTolerance,
  scopeOf,
  workGrowth,
} from "./work-gates.mjs";

/**
 * @typedef {import("./work-gates.mjs").KnownViolations} KnownViolations
 * @typedef {import("./work-gates.mjs").Tolerance} Tolerance
 * @typedef {{ name: string, budget?: string, statements: number, vmSteps?: number, rows: number, aggregatedRows: number, bytes?: number, items?: number, budgetRows?: number }} ScaleCase
 * @typedef {{ cases: ScaleCase[], finalize: { rows: number, vmSteps?: number } }} ScaleTierResult
 * @typedef {{ name: string, gate: "budget" | "growth" | "rows" | "aggregated" | "write", tier: string, outcome: "pass" | "fail" | "known" | "exempt" | "not-applied", rule: string, detail?: string }} ScaleVerdict
 * @typedef {Pick<ScaleVerdict, "name" | "gate" | "tier" | "outcome">} ScaleOutcome
 * @typedef {{ name: string, gate: string, tier: string, detail: string }} ScaleFinding
 */

// The scale bench's verdicts (docs/testing.md, "規模基準"), judged per tier and by set. Every tier above S is compared
// with S on its own, so a run of S,M,L judges M as well as L; the verdicts are items (case, gate, tier, measure), and
// a run is accepted when the items it owes are all among the items it judged without failure (`acceptanceProblems`).

export const ROW_GROWTH_FACTOR = 1.2;
export const ROW_GROWTH_SLACK = 10;

/** The measures a gate compares, as the report names them: an item of a verdict is one of them. */
export const GATE_MEASURES = /** @type {Record<string, string[]>} */ ({
  budget: ["rows", "bytes"],
  growth: ["executions", "vmSteps"],
  rows: ["rows"],
  aggregated: ["aggregatedRows"],
  write: ["rows", "vmSteps"],
});

/** The gates that compare a tier with S (the rest, a budget, holds at every tier). */
const COMPARED_GATES = /** @type {const} */ (["growth", "rows", "aggregated"]);
export const WRITE_CASE = "finalizeSession";

export const RULES = /** @type {Record<string, string>} */ ({
  budget: "rows and bytes within READ_BUDGETS (page size x constant + constant)",
  growth: `executions <= S + ${GROWTH.executionsSlack} and VM steps <= ${GROWTH.vmFactor} x S + ${GROWTH.vmSlack}`,
  rows: `rows <= ${ROW_GROWTH_FACTOR} x S + ${ROW_GROWTH_SLACK}; not applied to a case with a budget`,
  aggregated: `rows an exact COUNT(*) aggregated <= ${ROW_GROWTH_FACTOR} x S + ${ROW_GROWTH_SLACK}`,
  write:
    "the finalize transaction writes the same rows and runs the same VM steps at each tier as at S (finalizeWorkGrowth)",
  ceiling:
    "its recorded ceiling at the tier, in both directions (the work baseline's tolerance), during its phase (lib/work-gates.mjs, knownCeilingProblems)",
});

/**
 * The tiers each CI job owes (the table is in lib/work-gates.mjs, JOB_TIERS; scale-bench.yml's `scale-m` and
 * scale-bench-l.yml's `scale-l`): the owed set is the static case list (scale-cases.json) x these tiers, by
 * `requiredScaleItems`, not whatever the run happened to be asked to measure.
 */
export { JOB_TIERS };

/**
 * The tiers `job` owes: its row of the table, undefined for a job that is not in it (a name of Object.prototype is not).
 * @param {string | undefined} job
 * @returns {string[] | undefined}
 */
const tiersOfJob = (job) => (job !== undefined && Object.hasOwn(JOB_TIERS, job) ? JOB_TIERS[job] : undefined);

/**
 * The tiers `job` owes when it is in the table, else the run's own.
 * @param {string | undefined} job
 * @param {string[]} tiers
 * @returns {string[]}
 */
export const owedTiers = (job, tiers) => tiersOfJob(job) ?? tiers;

/**
 * A run whose `--tier` leaves out a tier its job owes: the wrong version of the workflow, red. O(tiers).
 * @param {string | undefined} job
 * @param {string[]} tiers
 * @returns {string[]}
 */
export function jobTierProblems(job, tiers) {
  const owed = tiersOfJob(job) ?? [];
  const missing = owed.filter((tier) => !tiers.includes(tier));
  return missing.length === 0
    ? []
    : [
        `job ${job} owes tiers ${owed.join(",")}, but the run measured ${tiers.join(",")} (missing ${missing.join(",")})`,
      ];
}

/**
 * A run of a job of the table that keeps only some cases (`--case`): the owed set is the committed list whatever the run
 * measured, so a job of the table owes all of it, and a filter is the one flag that would shrink what is measured below
 * it (a run of 13 cases of 236 items passed, red team ledger3, RT3-M2). The set of arguments a job may carry is
 * {--tier, --report} (tests/scripts/scale-bench-triggers.test.ts); this is the run's own check of the same fact: GITHUB_JOB in
 * the table implies no case filter. O(1).
 * @param {string | undefined} job
 * @param {string | undefined} caseFilter
 * @returns {string[]}
 */
export function jobCaseProblems(job, caseFilter) {
  return job !== undefined && Object.hasOwn(JOB_TIERS, job) && caseFilter !== undefined
    ? [`job ${job} owes every case of scale-cases.json, so it takes no --case=${caseFilter}`]
    : [];
}

/**
 * The cases a tier measured against the committed list, in both directions, with the budget each carries: a case that
 * is not measured is not judged, and one that is not listed is not owed. O(cases).
 * @param {string} tier
 * @param {Array<{ name: string, budget?: string }>} measured
 * @param {Array<{ name: string, budget?: string }>} expected
 * @returns {string[]}
 */
export function caseSetProblems(tier, measured, expected) {
  const budgetOf = (/** @type {Array<{ name: string, budget?: string }>} */ entries) =>
    new Map(entries.map((entry) => [entry.name, entry.budget ?? ""]));
  const have = budgetOf(measured);
  const want = budgetOf(expected);
  const problems = [];
  for (const [name, budget] of want)
    if (!have.has(name)) problems.push(`tier ${tier}: case "${name}" is in scale-cases.json but was not measured`);
    else if (have.get(name) !== budget)
      problems.push(`tier ${tier}: case "${name}" has budget "${have.get(name)}", scale-cases.json says "${budget}"`);
  for (const name of have.keys())
    if (!want.has(name)) problems.push(`tier ${tier}: case "${name}" was measured but is not in scale-cases.json`);
  return problems;
}

/**
 * The tiers compared with S: every tier above it, when S is among the tiers.
 * @param {string[]} tiers
 * @returns {string[]}
 */
export const comparedTiers = (tiers) => (tiers.includes("S") ? tiers.filter((tier) => tier !== "S") : []);

/**
 * @param {string} name
 * @param {string} gate
 * @param {string} tier
 * @param {string} measure
 */
const itemKey = (name, gate, tier, measure) => `${name}|${gate}|${tier}|${measure}`;

/**
 * The items a run of `tiers` owes, by formula from a case list (`cases`): a budget's rows and bytes at every
 * tier for each case with a budget; growth, rows and aggregated rows of each case, and the finalize write, at every
 * tier compared with S. The rows gate is not applied to a case with a budget, so it is not owed there.
 * @param {Array<{ name: string, budget?: string }>} cases
 * @param {string[]} tiers
 * @returns {string[]}
 */
export function requiredScaleItems(cases, tiers) {
  const items = [];
  for (const tier of tiers)
    for (const entry of cases)
      if (entry.budget)
        for (const measure of GATE_MEASURES.budget) items.push(itemKey(entry.name, "budget", tier, measure));
  for (const tier of comparedTiers(tiers)) {
    for (const entry of cases)
      for (const gate of COMPARED_GATES)
        if (!(gate === "rows" && entry.budget))
          for (const measure of GATE_MEASURES[gate]) items.push(itemKey(entry.name, gate, tier, measure));
    for (const measure of GATE_MEASURES.write) items.push(itemKey(WRITE_CASE, "write", tier, measure));
  }
  return items;
}

/**
 * The items a set of verdicts judged without failure: pass, a listed violation within its ceiling, exempt.
 * @param {ScaleOutcome[]} verdicts
 * @returns {Set<string>}
 */
export function passedScaleItems(verdicts) {
  return new Set(
    verdicts
      .filter((verdict) => verdict.outcome !== "fail")
      .flatMap((verdict) =>
        GATE_MEASURES[verdict.gate].map((measure) => itemKey(verdict.name, verdict.gate, verdict.tier, measure)),
      ),
  );
}

/**
 * What `owed` has beyond `verdicts`: required items that are not in the passed set, as the problems of a run.
 * @param {string[]} owed
 * @param {ScaleOutcome[]} verdicts
 * @returns {string[]}
 */
export function acceptanceProblems(owed, verdicts) {
  const passed = passedScaleItems(verdicts);
  const missing = owed.filter((item) => !passed.has(item));
  return missing.length === 0
    ? []
    : [
        `${missing.length} of ${owed.length} items owed (case|gate|tier|measure) were not judged or failed, first: ${missing
          .slice(0, 5)
          .join("; ")}`,
      ];
}

/**
 * Judges the tiers of one run: each tier above S against S, a budget at every tier, the known violations against their
 * ceiling at the tier and against staleness. `known` is the live known-violations table.
 * @param {Record<string, ScaleTierResult>} results
 * @param {string[]} tiers
 * @param {{ known: KnownViolations, budgetViolation: (entry: ScaleCase) => unknown, tolerance?: Tolerance }} options
 * @returns {{ failures: string[], reported: ScaleFinding[], verdicts: ScaleVerdict[], exempted: ScaleFinding[] }}
 */
export function evaluateScale(results, tiers, { known, budgetViolation, tolerance = repositoryTolerance() }) {
  /** @type {string[]} */
  const failures = [];
  /** @type {Map<string, ScaleFinding>} */
  const observed = new Map();
  // A rows formula that fails on a case with a budget: the budget gate decides it instead. It is listed, never counted
  // as passing, so a budget added to a case cannot make its known rows violation look fixed.
  const exempted = new Map();
  const stale = new Set();
  const overCeiling = new Map();
  const targets = comparedTiers(tiers);
  /**
   * @param {string} name
   * @param {string} gate
   * @param {string} tier
   */
  const key = (name, gate, tier) => `${name}|${gate}|${tier}`;
  /**
   * @param {string} name
   * @param {string} gate
   * @param {string} tier
   * @param {string} detail
   */
  const note = (name, gate, tier, detail) => observed.set(key(name, gate, tier), { name, gate, tier, detail });
  /**
   * @param {string} tier
   * @param {string} name
   */
  const found = (tier, name) => results[tier].cases.find((entry) => entry.name === name);
  for (const tier of tiers)
    for (const entry of results[tier].cases) {
      if (!entry.budget) continue;
      const violation = budgetViolation(entry);
      if (violation) note(entry.name, "budget", tier, `${tier}: ${JSON.stringify(violation)}`);
    }
  for (const tier of targets) {
    for (const small of results.S.cases) {
      const big = found(tier, small.name);
      if (!big) continue;
      const grew = workGrowth(small, big);
      if (grew) note(small.name, "growth", tier, `${grew} from S to ${tier}`);
      if (big.rows > small.rows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK) {
        const rows = `rows ${small.rows} at S, ${big.rows} at ${tier}`;
        if (small.budget) exempted.set(key(small.name, "rows", tier), rows);
        else note(small.name, "rows", tier, rows);
      }
      // Every case, a budget's too: the budget takes the list's exact total out, and this gate is where it is measured.
      if (big.aggregatedRows > small.aggregatedRows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK)
        note(
          small.name,
          "aggregated",
          tier,
          `counted rows ${small.aggregatedRows} at S, ${big.aggregatedRows} at ${tier}`,
        );
    }
    const grew = finalizeWorkGrowth(results.S.finalize, results[tier].finalize, tier);
    if (grew) note(WRITE_CASE, "write", tier, grew);
  }
  const knownKeys = new Set(
    Object.entries(known).flatMap(([name, entries]) => entries.map((entry) => `${name}|${entry.gate}`)),
  );
  // A known violation holds only during its phase, and only up to the work it was recorded at (its ceiling).
  for (const [name, entries] of Object.entries(known))
    for (const entry of entries) {
      const ended = phaseEnded(scopeOf(entry).phase);
      if (ended)
        failures.push(
          `${name}: the known ${entry.gate} violation ${ended}; fix it, or move it to a later phase in a reviewed change`,
        );
    }
  const reported = [];
  /**
   * @param {string} name
   * @param {string} gate
   * @param {string} tier
   * @param {ScaleCase} big
   */
  const bound = (name, gate, tier, big) => {
    const knownEntry = known[name]?.find((candidate) => candidate.gate === gate);
    if (knownEntry === undefined)
      throw new Error(`${name}: ${gate} is bounded only for a known violation, and there is none`);
    const problems = knownCeilingProblems(name, knownEntry, tier, big, tolerance);
    if (problems.length === 0) return;
    overCeiling.set(key(name, gate, tier), problems.join("; "));
    failures.push(...problems);
  };
  for (const entry of observed.values()) {
    if (!knownKeys.has(`${entry.name}|${entry.gate}`)) {
      failures.push(`${entry.name}: ${entry.gate} gate failed (${entry.detail})`);
      continue;
    }
    reported.push(entry);
    // A write has no ceiling; a growth, rows or aggregated violation is bounded at the tier it was observed at.
    if (entry.gate === "write" || entry.gate === "budget") continue;
    const big = found(entry.tier, entry.name);
    if (big) bound(entry.name, entry.gate, entry.tier, big);
  }
  // A budget holds at every tier and is bounded at every tier above S, wherever it was seen to fail.
  for (const [name, entries] of Object.entries(known))
    if (
      entries.some((entry) => entry.gate === "budget") &&
      tiers.some((tier) => observed.has(key(name, "budget", tier)))
    )
      for (const tier of tiers.filter((candidate) => candidate !== "S")) {
        const big = found(tier, name);
        if (big) bound(name, "budget", tier, big);
      }
  /**
   * @param {string} name
   * @param {string} gate
   * @param {string} tier
   * @param {string} text
   */
  const staleAt = (name, gate, tier, text) => {
    stale.add(key(name, gate, tier));
    failures.push(text);
  };
  for (const [name, entries] of Object.entries(known))
    for (const entry of entries) {
      if (entry.gate === "budget") {
        // A budget holds at every tier: stale when no tier of the run violates it.
        if (tiers.some((tier) => observed.has(key(name, "budget", tier)))) continue;
        if (!results[tiers[0]].cases.some((candidate) => candidate.name === name)) continue;
        for (const tier of tiers)
          staleAt(
            name,
            "budget",
            tier,
            `${name}: known violation for the budget gate now passes; retire it in scale-known-violations.json (a tombstone event in each tier's log)`,
          );
        continue;
      }
      for (const tier of targets) {
        if (observed.has(key(name, entry.gate, tier))) continue;
        const { onlyAt } = scopeOf(entry);
        if (onlyAt && onlyAt !== tier) continue;
        if (name !== WRITE_CASE && !found(tier, name)) continue;
        if (exempted.has(key(name, entry.gate, tier))) {
          staleAt(
            name,
            entry.gate,
            tier,
            `${name}: the known rows violation is exempted by the case's budget, not fixed (the rows formula still fails: ${exempted.get(key(name, entry.gate, tier))}); retire it in scale-known-violations.json (a tombstone event in each tier's log) and say in the commit that the budget now decides`,
          );
          continue;
        }
        // Every gate is work, so one passing run proves the entry stale.
        staleAt(
          name,
          entry.gate,
          tier,
          `${name}: known violation for the ${entry.gate} gate now passes at ${tier}; retire it in scale-known-violations.json (a tombstone event in each tier's log)`,
        );
      }
    }
  // Every case's verdict per gate and tier, and the rule it was judged by: pass, fail, known (listed violation), exempt.
  /** @type {ScaleVerdict[]} */
  const verdicts = [];
  /**
   * @param {string} name
   * @param {ScaleVerdict["gate"]} gate
   * @param {string} tier
   * @param {"not-applied"} [applicable]
   */
  const verdict = (name, gate, tier, applicable) => {
    const itemKeyOf = key(name, gate, tier);
    const outcome =
      overCeiling.has(itemKeyOf) || stale.has(itemKeyOf)
        ? "fail"
        : observed.has(itemKeyOf)
          ? knownKeys.has(`${name}|${gate}`)
            ? "known"
            : "fail"
          : exempted.has(itemKeyOf)
            ? "exempt"
            : applicable === "not-applied"
              ? "not-applied"
              : "pass";
    const detail = [observed.get(itemKeyOf)?.detail ?? exempted.get(itemKeyOf), overCeiling.get(itemKeyOf)]
      .filter(Boolean)
      .join("; ");
    verdicts.push({
      name,
      gate,
      tier,
      outcome,
      rule:
        outcome === "exempt" || outcome === "not-applied"
          ? `${RULES.rows} (budget decides)`
          : knownKeys.has(`${name}|${gate}`) && observed.has(itemKeyOf)
            ? `${RULES[gate]}; listed in scale-known-violations.json, within ${RULES.ceiling}`
            : RULES[gate],
      ...(detail ? { detail } : {}),
    });
  };
  for (const entry of results[tiers[0]].cases) {
    for (const tier of tiers) if (entry.budget) verdict(entry.name, "budget", tier);
    for (const tier of targets)
      for (const gate of COMPARED_GATES)
        verdict(entry.name, gate, tier, gate === "rows" && entry.budget ? "not-applied" : undefined);
  }
  for (const tier of targets) verdict(WRITE_CASE, "write", tier);
  return {
    failures,
    reported,
    verdicts,
    exempted: [...exempted].map(([exemptKey, detail]) => {
      const [name, , tier] = exemptKey.split("|");
      return { name, gate: "rows", tier, detail };
    }),
  };
}

/**
 * Refuses an answer that leaves a case nothing to measure.
 *
 * @template C
 * @param {{ name: string, nonEmpty: (result: any, context: C) => boolean }} entry
 * @param {any} result
 * @param {C} context
 */
export function checkResult(entry, result, context) {
  const outcome = result?.outcome;
  if (result === undefined || outcome === "skipped" || outcome === "not_found" || outcome === "rejected") {
    throw new Error(`Case "${entry.name}" did not return data (${String(outcome)}).`);
  }
  if (!entry.nonEmpty(result, context))
    throw new Error(`Case "${entry.name}" returned an empty result or the wrong page, so it measured nothing.`);
}
