import { readFileSync } from "node:fs";
import { join } from "node:path";

// The read-work gates shared by the scale bench, scale-compare, the read-paths work baseline and its base-branch check
// (docs/testing.md, "讀取工作量"). Tolerances live here, not in the baseline file, so editing the file cannot widen them.

/**
 * The phase of the 1.8 redesign (#659) in progress. A known violation or listed growth attributed to an earlier phase
 * has outlived the phase that was to remove it and fails (scale.bench.mjs, read-budgets.test.ts); raise this in the
 * commit that closes a phase.
 */
export const CURRENT_PHASE = 1;

/** Why an entry attributed to `phase` no longer holds, or undefined. */
export function phaseEnded(phase) {
  if (!Number.isInteger(phase)) return `has no phase (an integer)`;
  return phase < CURRENT_PHASE ? `phase ${phase} has ended (the current phase is ${CURRENT_PHASE})` : undefined;
}

/** Two tiers of one case: a bounded read runs the same statements, and its VM steps stay within 1.25 x + 500. */
export const GROWTH = { executionsSlack: 2, vmFactor: 1.25, vmSlack: 500 };

/**
 * Allowed difference between a baseline value and a measurement of the same case on the same data, per measure:
 * `factor` of the baseline, at most `cap`, plus `slack`. The seeded read-paths data (seeded ids, pinned clock) measured
 * the same values in every run, including under full CPU load (docs/testing.md, "讀取工作量"), so the counts are exact.
 * VM steps keep a small band so a change of a few steps (an unrelated trigger, a reordered predicate) needs no recorded
 * raise. The cap keeps the band from growing with the case: one extra full scan of 5,000 Sessions inside an existing
 * statement costs 15,511 to 20,010 VM steps (synthetic table, red team F4), above the widest band (5,050). The
 * regressions this guards against (K2: VM steps 2x, F3: executions 26x) are far outside it. `changes` (rows written,
 * FTS5's shadow-table writes included) is exact like the other counts.
 */
export const BASELINE_TOLERANCE = {
  executions: { factor: 0, cap: 0, slack: 0 },
  rows: { factor: 0, cap: 0, slack: 0 },
  bytes: { factor: 0, cap: 0, slack: 0 },
  vmSteps: { factor: 0.02, cap: 5000, slack: 50 },
  changes: { factor: 0, cap: 0, slack: 0 },
  appliesToUnits: { factor: 0, cap: 0, slack: 0 },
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
  const { factor, cap, slack } = BASELINE_TOLERANCE[measure];
  const width = Math.min(Math.ceil(baseline * factor), cap) + slack;
  return { low: baseline - width, high: baseline + width };
}

const ISSUE = /^#\d+$/;

/** What a pending deadline is checked against: the repository's package.json version and today's UTC date. */
export function workClock(repositoryRoot) {
  const { version } = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  return { version, today: new Date().toISOString().slice(0, 10) };
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^\d+\.\d+\.\d+$/;

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/**
 * Why a case's `pending` mark does not hold, or undefined. A pending case is left out of `--check` until its deadline,
 * so the mark must say why (`reason`), under which issue, and until when: `until` is a release version (the mark ends
 * when package.json reaches it) or a date (it ends after that day). An ended mark fails, so a skip cannot outlive its
 * reason.
 */
export function pendingProblem(name, pending, { version, today }) {
  if (pending === undefined) return undefined;
  const shape = `pending: { reason, issue: "#n", until: "<version x.y.z or date yyyy-mm-dd>" }`;
  if (typeof pending !== "object" || pending === null) return `${name}: pending must be an object (${shape})`;
  const { reason, issue, until } = pending;
  if (typeof reason !== "string" || reason.trim() === "" || typeof issue !== "string" || !ISSUE.test(issue))
    return `${name}: pending needs a reason and an issue (${shape})`;
  if (typeof until !== "string" || !(VERSION.test(until) || DATE.test(until)))
    return `${name}: pending needs a deadline (${shape})`;
  if (VERSION.test(until) ? compareVersions(version, until) >= 0 : today > until)
    return `${name}: pending ended at ${until} (${reason}, ${issue}); re-record the case or remove the mark`;
  return undefined;
}

/**
 * Compares measured cases with the baseline's. A value above its band is a regression; below it, a stale baseline
 * (it would hide the next regression up to its old value); both fail. A measure on one side only fails too: a measure
 * the baseline lacks guards nothing, and one the run lacks was not checked (VM steps before Node 26.8 fail separately).
 * A case missing on either side is listed. A pending case is skipped until its deadline (`pendingProblem`).
 */
export function compareToBaseline(baselineCases, measuredCases, clock) {
  const regressions = [];
  const stale = [];
  const missing = [];
  for (const [name, measured] of Object.entries(measuredCases)) {
    const baseline = baselineCases[name];
    if (!baseline) {
      missing.push(`${name}: measured but not in the baseline`);
      continue;
    }
    if (baseline.pending !== undefined) {
      const problem = pendingProblem(name, baseline.pending, clock);
      if (problem) missing.push(problem);
      continue;
    }
    for (const measure of BASELINE_MEASURES) {
      if (measured[measure] === undefined && baseline[measure] === undefined) continue;
      if (baseline[measure] === undefined) {
        missing.push(`${name}: ${measure} measured but not in the baseline`);
        continue;
      }
      if (measured[measure] === undefined) {
        missing.push(`${name}: ${measure} in the baseline but not measured`);
        continue;
      }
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

function explains(entry) {
  return (
    typeof entry.reason === "string" &&
    entry.reason.trim() !== "" &&
    typeof entry.issue === "string" &&
    ISSUE.test(entry.issue)
  );
}

/**
 * The problems of `head` against `base` (the baseline at the merge base): a value can only move up with a recorded
 * reason, and no case or measure can leave the comparison unrecorded.
 *
 * - A measure whose head value is above the base value's band needs a `raised` entry the base does not have, with
 *   `from` and `to` equal to the two values, a reason and an issue. Pending does not exempt a case from this.
 * - A measure the base has must stay in the head.
 * - A case the base has must stay in the head, or be listed in the head's `retired` with a reason and an issue; a
 *   renamed case names its new name in `renamedTo`, and the new case is compared with the old one's values.
 * - Every pending mark in the head must hold (`pendingProblem`).
 * New cases and lowered values need nothing.
 */
export function unexplainedRaises(base, head, clock) {
  const problems = [];
  const key = (entry) => JSON.stringify([entry.measure, entry.from, entry.to, entry.issue, entry.reason]);
  const headCases = head.cases ?? {};
  const baseCases = base.cases ?? {};
  const retiredBefore = new Set((base.retired ?? []).map((entry) => entry.name));
  const retired = new Map();
  for (const entry of head.retired ?? []) {
    if (typeof entry?.name !== "string" || !explains(entry)) {
      problems.push(`retired ${JSON.stringify(entry)}: needs { name, issue: "#n", reason } (renamedTo for a rename)`);
      continue;
    }
    if (entry.name in headCases) problems.push(`${entry.name}: listed in retired but still in the baseline`);
    if (entry.renamedTo !== undefined && !(entry.renamedTo in headCases))
      problems.push(`${entry.name}: renamed to "${entry.renamedTo}", which is not in the baseline`);
    retired.set(entry.name, entry);
  }
  const predecessor = new Map();
  for (const [name, was] of Object.entries(baseCases)) {
    if (name in headCases) {
      predecessor.set(name, { from: name, was });
      continue;
    }
    const entry = retired.get(name);
    if (!entry || retiredBefore.has(name)) {
      problems.push(
        `${name}: in the base baseline but gone from the head; record it in retired { name, issue, reason, renamedTo? } (--retire)`,
      );
      continue;
    }
    if (entry.renamedTo !== undefined && entry.renamedTo in headCases && !(entry.renamedTo in baseCases))
      predecessor.set(entry.renamedTo, { from: name, was });
  }
  for (const [name, now] of Object.entries(headCases)) {
    const problem = pendingProblem(name, now.pending, clock);
    if (problem) problems.push(problem);
    const link = predecessor.get(name);
    if (!link) continue;
    const { from, was } = link;
    const label = from === name ? name : `${name} (renamed from ${from})`;
    const before = new Set((from === name ? (was.raised ?? []) : []).map(key));
    const added = (now.raised ?? []).filter((entry) => !before.has(key(entry)));
    for (const measure of BASELINE_MEASURES) {
      if (was[measure] === undefined) continue;
      if (now[measure] === undefined) {
        problems.push(`${label}: ${measure} is in the base baseline but gone from the head`);
        continue;
      }
      if (now[measure] <= toleranceBand(measure, was[measure]).high) continue;
      const explained = added.some(
        (entry) =>
          entry.measure === measure && entry.from === was[measure] && entry.to === now[measure] && explains(entry),
      );
      if (!explained)
        problems.push(
          `${label}: ${measure} raised ${was[measure]} -> ${now[measure]} without a raised entry { measure, from: ${was[measure]}, to: ${now[measure]}, issue, reason } (use --update-baseline --reason --issue)`,
        );
    }
  }
  return problems;
}

/** The measures a known scale violation's ceiling bounds, per gate, as [report field, baseline measure]. */
const CEILING_MEASURES = {
  growth: [
    ["statements", "executions"],
    ["vmSteps", "vmSteps"],
  ],
  rows: [["rows", "rows"]],
  budget: [
    ["rows", "rows"],
    ["bytes", "bytes"],
  ],
};

/**
 * A known scale violation still has an upper bound: `at[tier][state]` records the work its case did at that tier
 * (`statements`, `vmSteps`, `rows`, `bytes`; growth is bounded by the first two, rows by rows, a budget by rows and
 * bytes), and a run at the same tier, which is the same seeded data, may not exceed it beyond
 * the work baseline's tolerance. Without it a listed case could grow two or three times further and still read as
 * "known" (red team F4). Returns the problems for one case; `work(state)` is the case's work at `tier` in a state.
 */
export function knownCeilingProblems(name, entry, tier, work) {
  const measures = CEILING_MEASURES[entry.gate];
  if (!measures) return [];
  const recorded = entry.at?.[tier];
  if (!recorded)
    return [
      `${name}: the known ${entry.gate} violation has no recorded ceiling at ${tier}; record it (scale-compare.mjs --record-ceilings)`,
    ];
  const problems = [];
  for (const state of STAT_STATES) {
    const now = work(state);
    const ceiling = recorded[state];
    if (!now) continue;
    if (!ceiling) {
      problems.push(`${name}: the known ${entry.gate} violation has no recorded ceiling at ${tier} (${state})`);
      continue;
    }
    for (const [field, measure] of measures) {
      if (now[field] === undefined) continue;
      if (ceiling[field] === undefined) {
        problems.push(`${name}: the known ${entry.gate} violation records no ${measure} at ${tier} (${state})`);
        continue;
      }
      const { high } = toleranceBand(measure, ceiling[field]);
      if (now[field] > high)
        problems.push(
          `${name}: the known ${entry.gate} violation grew past its recorded ceiling at ${tier} (${state}): ${measure} ${now[field]}, recorded ${ceiling[field]} (allowed up to ${high})`,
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
