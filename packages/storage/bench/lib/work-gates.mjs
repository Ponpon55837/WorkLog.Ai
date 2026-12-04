// The read-work gates shared by the scale bench, scale-compare, the read-paths work baseline and its base-branch check
// (docs/testing.md, "讀取工作量"). Tolerances live here, not in the baseline file, so editing the file cannot widen them.

/** Two tiers of one case: a bounded read runs the same statements, and its VM steps stay within 1.25 x + 500. */
export const GROWTH = { executionsSlack: 2, vmFactor: 1.25, vmSlack: 500 };

/**
 * Allowed difference between a baseline value and a measurement of the same case on the same data, per measure:
 * `factor` of the baseline plus `slack`. The seeded read-paths data (seeded ids, pinned clock) measured the same values
 * in every run, including under full CPU load (docs/testing.md, "讀取工作量"), so the counts are exact. VM steps keep a
 * small band so a change of a few steps (an unrelated trigger, a reordered predicate) needs no recorded raise; the
 * regressions this guards against (K2: VM steps 2x, F3: executions 26x) are far outside it.
 */
export const BASELINE_TOLERANCE = {
  executions: { factor: 0, slack: 0 },
  rows: { factor: 0, slack: 0 },
  bytes: { factor: 0, slack: 0 },
  vmSteps: { factor: 0.02, slack: 50 },
  appliesToUnits: { factor: 0, slack: 0 },
};

export const BASELINE_MEASURES = Object.keys(BASELINE_TOLERANCE);

/** Why `big` did more SQL work than `small` (two tiers of one case), or undefined. VM steps only when both have them. */
export function workGrowth(small, big) {
  if (big.statements > small.statements + GROWTH.executionsSlack)
    return `executions ${small.statements} -> ${big.statements} (limit +${GROWTH.executionsSlack})`;
  if (
    small.vmSteps !== undefined &&
    big.vmSteps !== undefined &&
    big.vmSteps > GROWTH.vmFactor * small.vmSteps + GROWTH.vmSlack
  )
    return `VM steps ${small.vmSteps} -> ${big.vmSteps} (${(big.vmSteps / small.vmSteps).toFixed(2)}x, limit ${GROWTH.vmFactor}x + ${GROWTH.vmSlack})`;
  return undefined;
}

/** The band a measurement of `baseline` may fall in. */
export function toleranceBand(measure, baseline) {
  const { factor, slack } = BASELINE_TOLERANCE[measure];
  const width = Math.ceil(baseline * factor) + slack;
  return { low: baseline - width, high: baseline + width };
}

/**
 * Compares measured cases with the baseline's. A value above its band is a regression; below it, a stale baseline
 * (it would hide the next regression up to its old value); both fail. A measure the run did not take (VM steps before
 * Node 26.8) is skipped; a case missing on either side is listed.
 */
export function compareToBaseline(baselineCases, measuredCases) {
  const regressions = [];
  const stale = [];
  const missing = [];
  for (const [name, measured] of Object.entries(measuredCases)) {
    const baseline = baselineCases[name];
    if (!baseline) {
      missing.push(`${name}: measured but not in the baseline`);
      continue;
    }
    if (baseline.pending) continue;
    for (const measure of BASELINE_MEASURES) {
      if (measured[measure] === undefined || baseline[measure] === undefined) continue;
      const band = toleranceBand(measure, baseline[measure]);
      const line = `${name}: ${measure} ${measured[measure]} against the baseline ${baseline[measure]} (allowed ${band.low}..${band.high})`;
      if (measured[measure] > band.high) regressions.push(line);
      else if (measured[measure] < band.low) stale.push(line);
    }
  }
  for (const name of Object.keys(baselineCases))
    if (!(name in measuredCases)) missing.push(`${name}: in the baseline but not measured`);
  return { regressions, stale, missing };
}

/**
 * The raises of `head` against `base` that carry no reason: a measure whose head value is above the base value's band
 * needs a `raised` entry the base does not have, with `from` and `to` equal to the two values and a non-empty reason
 * and issue. New cases and lowered values need none. A case marked pending is not compared.
 */
export function unexplainedRaises(base, head) {
  const problems = [];
  const key = (entry) => JSON.stringify([entry.measure, entry.from, entry.to, entry.issue, entry.reason]);
  for (const [name, now] of Object.entries(head.cases ?? {})) {
    const was = base.cases?.[name];
    if (!was || was.pending || now.pending) continue;
    const before = new Set((was.raised ?? []).map(key));
    const added = (now.raised ?? []).filter((entry) => !before.has(key(entry)));
    for (const measure of BASELINE_MEASURES) {
      if (now[measure] === undefined || was[measure] === undefined) continue;
      if (now[measure] <= toleranceBand(measure, was[measure]).high) continue;
      const explained = added.some(
        (entry) =>
          entry.measure === measure &&
          entry.from === was[measure] &&
          entry.to === now[measure] &&
          typeof entry.reason === "string" &&
          entry.reason.trim() !== "" &&
          typeof entry.issue === "string" &&
          /^#\d+$/.test(entry.issue),
      );
      if (!explained)
        problems.push(
          `${name}: ${measure} raised ${was[measure]} -> ${now[measure]} without a raised entry { measure, from: ${was[measure]}, to: ${now[measure]}, issue, reason } (use --update-baseline --reason --issue)`,
        );
    }
  }
  return problems;
}

/**
 * The two planner-statistics states every work gate measures. Which of two conditions on one side of an indexed column
 * the planner seeks can flip with `sqlite_stat1` (one daily-bucket statement: 69 k VM steps without statistics, 1.32 M
 * after ANALYZE), and the product's maintenance runs ANALYZE, so a gate that measures one state catches half of them.
 */
export const STAT_STATES = ["no-stats", "analyzed"];

/** Puts `db` into `state`: no statistics (deleted, and the planner reloaded) or a fresh ANALYZE of every table. */
export function setStatState(db, state) {
  if (state === "analyzed") {
    db.exec("ANALYZE");
    return;
  }
  const hasStats = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_stat1'").get();
  if (!hasStats) return;
  db.exec("DELETE FROM sqlite_stat1");
  // ANALYZE of the schema table reloads the statistics tables into the planner.
  db.exec("ANALYZE sqlite_schema");
}
