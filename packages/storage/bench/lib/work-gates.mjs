import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { conflictKey, eventsProblems, foldLog, isTombstone, isValid, logShapeProblems } from "./ledger.mjs";

// The read-work gates shared by the scale bench, scale-compare, the read-paths work baseline and its history check
// (docs/testing.md, "讀取工作量"). The records are ledgers (lib/ledger.mjs): sequences of events whose last value is the
// value to hold; the tolerances, the Node the values were measured with and the seeded data's hash are sequences too,
// so editing a file cannot widen a band without an event the history keeps.

/**
 * The phase of the 1.8 redesign (#659) in progress. A known violation or listed growth attributed to an earlier phase
 * has outlived the phase that was to remove it and fails (scale.bench.mjs, read-budgets.test.ts); raise this in the
 * commit that closes a phase.
 */
export const CURRENT_PHASE = 1;

/**
 * The last phase of the redesign (#659 names phases 0 to 5). A phase is in CURRENT_PHASE..LAST_PHASE: an entry
 * attributed to a phase beyond the last would never end, whatever the current phase becomes.
 */
export const LAST_PHASE = 5;

/** Why `phase` is not a phase an entry can be attributed to, or undefined: an integer, at most LAST_PHASE. */
export function phaseProblem(phase) {
  if (!Number.isInteger(phase)) return `has no phase (an integer)`;
  return phase > LAST_PHASE
    ? `phase ${phase} is beyond the last phase (${LAST_PHASE}), so it would never end`
    : undefined;
}

/** Why an entry attributed to `phase` no longer holds, or undefined. */
export function phaseEnded(phase) {
  const problem = phaseProblem(phase);
  if (problem) return problem;
  return phase < CURRENT_PHASE ? `phase ${phase} has ended (the current phase is ${CURRENT_PHASE})` : undefined;
}

/** Two tiers of one case: a bounded read runs the same statements, and its VM steps stay within 1.25 x + 500. */
export const GROWTH = { executionsSlack: 2, vmFactor: 1.25, vmSlack: 500 };

/** The counts the work baseline records for a case: what one read does to the database. */
export const BASELINE_MEASURES = ["executions", "rows", "bytes", "vmSteps", "changes", "appliesToUnits", "ftsSegments"];

/** Every count with a band: the baseline's and `aggregatedRows` (the rows an exact COUNT(*) aggregated; only the scale bench's ceilings bound it). */
export const WORK_MEASURES = [...BASELINE_MEASURES, "aggregatedRows"];

/** The measures of a case's events: its counts, and `result` (the hash of what the read returned), compared exactly. */
const CASE_MEASURES = [...BASELINE_MEASURES, "result"];

export const TOLERANCE = "(tolerance)";
export const MEASURED_WITH = "(measuredWith)";
export const FIXTURE = "(fixture)";
/** The sequences of the work baseline that are not cases, and the measures each holds. */
const META_MEASURES = {
  [TOLERANCE]: WORK_MEASURES,
  [MEASURED_WITH]: ["node", "sqlite"],
  [FIXTURE]: ["fixture", "sessions"],
};

/** The measures an entry's `excuse` sequence holds: the phase it is attributed to, and the one tier it is checked at. */
const EXCUSE_MEASURES = ["phase", "onlyAt"];

/**
 * What an event's value may be, whatever the sequence it is in (valid(e), lib/ledger.mjs): a band for a measure with one,
 * else a count, a hash, a version, a phase or a tier name by the measure. B skips the events that fail it; which measures
 * a given sequence may hold is R3's rule for a new event (`valueProblem(measures, ...)`).
 */
function eventValueProblem(measure, value) {
  if (isObject(value)) return bandProblem(measure, value);
  return valueProblem(
    [...WORK_MEASURES, "result", "node", "sqlite", "fixture", "sessions", ...EXCUSE_MEASURES],
    measure,
    value,
  );
}

/** B of `log`: lib/ledger.mjs `foldLog` with this ledger's validity. */
export const fold = (log) => foldLog(log, eventValueProblem);

/** Whether `event` is valid in any ledger file of this directory: the validity `historyProblems` and `fold` share. */
export const isValidEvent = (event) => isValid(event, eventValueProblem);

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

/**
 * The finalize transaction's work at the largest tier against S, or undefined when it holds. One finalize writes the
 * same rows whatever the database holds, so `rows(N) = rows(S)`. Its VM steps are `c(input) + 0 x depth(N)`: every
 * B-tree it reads or writes is reached by a seek or an insert, one VM step at any depth, so the depth that grows as
 * log(N) adds pages read and WAL frames written but no steps, and any other growth is a scan. Both are compared exactly.
 * Without `StatementSync.stat` (before Node 26.8) only the rows are.
 */
export function finalizeWorkGrowth(small, large, largest) {
  const grew = [];
  if (large.rows !== small.rows) grew.push(`rows ${small.rows} at S, ${large.rows} at ${largest}`);
  if (small.vmSteps !== undefined && large.vmSteps !== small.vmSteps)
    grew.push(`VM steps ${small.vmSteps} at S, ${large.vmSteps} at ${largest}`);
  return grew.length > 0 ? grew.join("; ") : undefined;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** A recorded or measured amount of work: a non-negative safe integer (red team gates round 4, H1). */
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const shown = (value) => (typeof value === "number" ? String(value) : JSON.stringify(value));
const HASH = /^[0-9a-f]{32}$/;
/** What `result` and `fixture` are: hashes, compared exactly. */
const HASHED = new Set(["result", "fixture"]);

/** The tolerance table of a baseline: B of every measure of its `(tolerance)` sequence. */
export function toleranceOf(file) {
  return fold(file?.[TOLERANCE]).values;
}

/**
 * Allowed difference between a recorded value and a measurement of the same case on the same data, per measure:
 * `factor` of the recorded value, at most `cap`, plus `slack`, in the `(tolerance)` sequence of work-baseline.json. The
 * counts are exact (the seeded data, ids and clock measured the same values in every run, full CPU load included,
 * docs/testing.md); VM steps keep a small band so a change of a few steps needs no event, and its cap keeps the band
 * from growing with the case: one extra full scan of 5,000 Sessions inside an existing statement costs 15,511 to 20,010
 * steps, above the widest band (5,050). `baseline` must be a count: a string made `+` concatenate ("5000" + 150).
 */
export function toleranceBand(measure, baseline, tolerance) {
  if (!isCount(baseline)) throw new TypeError(`${measure}: ${shown(baseline)} is not a count (a non-negative integer)`);
  const band = tolerance?.[measure];
  if (!band) throw new TypeError(`${measure}: the (tolerance) sequence has no band for it`);
  const width = Math.min(Math.ceil(baseline * band.factor), band.cap) + band.slack;
  return { low: baseline - width, high: baseline + width };
}

const BASELINE_FILE = fileURLToPath(new URL("../work-baseline.json", import.meta.url));
/** The tolerance of this checkout's work-baseline.json, for the callers that hold no baseline of their own. */
export function repositoryTolerance() {
  return toleranceOf(JSON.parse(readFileSync(BASELINE_FILE, "utf8")));
}

/** Whether `value` is beyond the band of the recorded `was`; `result` is held to equality. */
export function movedBeyond(measure, was, value, tolerance) {
  if (HASHED.has(measure)) return value !== was;
  const { low, high } = toleranceBand(measure, was, tolerance);
  return value < low || value > high;
}

const ISSUE = /^#\d+$/;

/** What a pending deadline is checked against: the repository's package.json version. */
export function workClock(repositoryRoot) {
  const { version } = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  return { version };
}
const VERSION = /^\d+\.\d+\.\d+$/;

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** The first release of the minor line after `version`'s: 1.7.28 -> 1.8.0. */
function nextMinor(version) {
  const [major, minor] = version.split(".").map(Number);
  return `${major}.${minor + 1}.0`;
}

/**
 * Why a case's `pending` mark (the `pending` of its last event, with that event's issue and reason; an event without
 * one ends it) does not hold, or undefined. A pending case may sit below its band (a stale value need
 * not be re-recorded until the work it waits for lands), never above it, so the mark must say why (`reason`), under
 * which issue, and until which release: `until` is a version no later than the next minor release (x.(y+1).0) of the
 * repository's package.json, and the mark ends when package.json reaches it. So a mark lives at most until the next
 * minor release, and an ended mark fails.
 */
export function pendingProblem(name, pending, { version }) {
  if (pending === undefined) return undefined;
  const shape = `an event with pending: { until: "<release x.y.z, at most ${nextMinor(version)}>" }, an issue and a reason`;
  if (typeof pending !== "object" || pending === null) return `${name}: pending must be an object (${shape})`;
  const { reason, issue, until } = pending;
  if (typeof reason !== "string" || reason.trim() === "" || typeof issue !== "string" || !ISSUE.test(issue))
    return `${name}: pending needs a reason and an issue (${shape})`;
  if (typeof until !== "string" || !VERSION.test(until)) return `${name}: pending needs a release deadline (${shape})`;
  if (compareVersions(version, until) >= 0)
    return `${name}: pending ended at ${until} (${reason}, ${issue}); re-record the case or remove the mark`;
  if (compareVersions(until, nextMinor(version)) > 0)
    return `${name}: pending until ${until} outlives the next minor release ${nextMinor(version)} (${shape})`;
  return undefined;
}

/** `pendingProblem` for every case of a baseline. */
export function pendingProblems(baseline, clock) {
  return Object.entries(baseline ?? {}).flatMap(([name, log]) => {
    const { pending } = name.startsWith("(") ? {} : fold(log);
    return pendingProblem(name, pending, clock) ?? [];
  });
}

const isMeta = (name) => Object.hasOwn(META_MEASURES, name);

/**
 * R1 for the work baseline: compares the measured cases with B of each case's sequence, in both directions. A value
 * above its band is a regression, below it a stale record (it would hide the next regression up to the old value),
 * a different `result` a changed answer; a measure or case on one side only is listed. A pending case may be stale
 * until its deadline (`pendingProblem`), but a regression fails it like any other. `only` (a `--case` run) names the
 * one case whose absence from the run is not a finding.
 */
export function compareToLedger(ledger, measured, clock, only) {
  const tolerance = toleranceOf(ledger);
  const regressions = [];
  const stale = [];
  const missing = [];
  for (const [name, values] of Object.entries(measured)) {
    const log = ledger[name];
    if (!Array.isArray(log) || isMeta(name)) {
      missing.push(`${name}: measured but not in the ledger; add its first event (--update-baseline --reason --issue)`);
      continue;
    }
    const { values: recorded, retired, pending } = fold(log);
    if (retired) {
      missing.push(`${name}: retired in the ledger but measured; revive it with an event listing every measure`);
      continue;
    }
    if (pending !== undefined) {
      const problem = pendingProblem(name, pending, clock);
      if (problem) missing.push(problem);
    }
    for (const measure of CASE_MEASURES) {
      if (values[measure] === undefined && recorded[measure] === undefined) continue;
      if (recorded[measure] === undefined) {
        missing.push(`${name}: ${measure} measured but not in the ledger`);
        continue;
      }
      if (values[measure] === undefined) {
        missing.push(`${name}: ${measure} in the ledger but not measured`);
        continue;
      }
      if (measure === "result") {
        if (values.result !== recorded.result)
          regressions.push(
            `${name}: result ${values.result} against the ledger ${recorded.result} (the answer changed)`,
          );
        continue;
      }
      const band = toleranceBand(measure, recorded[measure], tolerance);
      const line = `${name}: ${measure} ${values[measure]} against the ledger ${recorded[measure]} (allowed ${band.low}..${band.high})`;
      if (values[measure] > band.high) regressions.push(line);
      else if (values[measure] < band.low && pending === undefined) stale.push(line);
    }
  }
  for (const [name, log] of Object.entries(ledger))
    if (!isMeta(name) && !(name in measured) && name !== only && !fold(log).retired)
      if (only === undefined)
        missing.push(`${name}: in the ledger but not measured; retire it (--update-baseline --retire)`);
  return { regressions, stale, missing };
}

/** The Node and SQLite that measure VM steps: the run must be on the pair the `(measuredWith)` sequence holds. */
export function engineProblem(ledger, now) {
  const { node, sqlite } = fold(ledger[MEASURED_WITH]).values;
  return now.node === node && now.sqlite === sqlite
    ? undefined
    : `the ledger was measured with Node ${node} (SQLite ${sqlite}); this run uses Node ${now.node} (SQLite ${now.sqlite}). Run the work check on that exact Node, or append an event to ${MEASURED_WITH} (--update-baseline --reason --issue)`;
}

/**
 * The measures of a `to` that do not hold their recorded value: no value yet, one beyond its band, or one that
 * `conflicted` names (R2b: events of the history that no later event covers state other values, so the value is written
 * once more, by an event that covers them all). One rule for the check and the writer: valueConflicts (lib/ledger.mjs).
 */
function movedTo(recorded, values, measures, tolerance, conflicted = () => false) {
  return Object.fromEntries(
    measures.flatMap((measure) =>
      values[measure] !== undefined &&
      (recorded[measure] === undefined ||
        conflicted(measure) ||
        movedBeyond(measure, recorded[measure], values[measure], tolerance))
        ? [[measure, values[measure]]]
        : [],
    ),
  );
}

const explained = (reason, issue) => Boolean(reason?.trim()) && ISSUE.test(issue ?? "");

/**
 * `--update-baseline`: appends to the ledger the events the measurement owes it, and nothing else. A measure inside the
 * band of its recorded value is not written, so steps inside the band cannot add up to a drift, unless `conflicts` (the
 * `conflictKey`s of valueConflicts, the same R2b the check applies) holds its (sequence, measure): then it is written
 * once more, so the new event covers the ones no event covers. A case's first event
 * lists every measure, a later one only the measures that left their band. Every event needs `reason` and `issue`. A
 * case this run did not measure keeps its log, unless `retire` names it: then its log ends with a tombstone. Moving
 * to another Node or SQLite, or to other seeded data, is an event of `(measuredWith)` or `(fixture)`. Returns the
 * refusals; nothing is to be written when there are any.
 */
export function updateLedger(
  ledger,
  measured,
  { reason, issue, retire = [], clock, engine, fixture, conflicts = new Set() },
) {
  const refusals = [];
  const next = { ...ledger };
  const tolerance = toleranceOf(ledger);
  const ok = explained(reason, issue);
  const append = (name, event) => {
    next[name] = [...(next[name] ?? []), { ...event, issue, reason: reason.trim() }];
  };
  const moveMeta = (name, values, what) => {
    const recorded = fold(ledger[name]).values;
    if (
      Object.entries(values).every(
        ([measure, value]) => recorded[measure] === value && !conflicts.has(conflictKey(name, measure)),
      )
    )
      return;
    if (!ok) refusals.push(`${what} moved from ${shown(recorded)} to ${shown(values)}; pass --reason and --issue=#n`);
    else append(name, { to: values });
  };
  moveMeta(MEASURED_WITH, engine, "the Node and SQLite");
  if (fixture !== undefined) moveMeta(FIXTURE, fixture, "the seeded data");
  for (const name of retire) {
    const state = fold(ledger[name]);
    if (!Array.isArray(ledger[name]) || isMeta(name)) refusals.push(`--retire "${name}": not a case of the ledger`);
    else if (state.retired) refusals.push(`--retire "${name}": already retired`);
    else if (name in measured) refusals.push(`--retire "${name}": still measured`);
    else if (!ok) refusals.push(`--retire "${name}" needs --reason and --issue=#n`);
    else append(name, { retired: true });
  }
  for (const [name, values] of Object.entries(measured)) {
    if (isMeta(name)) continue;
    const { values: recorded, pending } = fold(ledger[name]);
    const pendingIssue = pendingProblem(name, pending, clock);
    if (pendingIssue) refusals.push(pendingIssue);
    for (const measure of CASE_MEASURES)
      if (values[measure] === undefined && recorded[measure] !== undefined)
        refusals.push(`${name}: ${measure} is recorded but was not measured`);
    const to = movedTo(recorded, values, CASE_MEASURES, tolerance, (measure) =>
      conflicts.has(conflictKey(name, measure)),
    );
    if (Object.keys(to).length === 0) continue;
    if (!ok)
      refusals.push(
        `${name}: ${Object.keys(to).join(", ")} ${Object.keys(recorded).length === 0 ? "are new" : "left the band"}; pass --reason and --issue=#n`,
      );
    else append(name, { to });
  }
  return refusals.length > 0 ? { refusals } : { refusals, ledger: next };
}

/**
 * The measures a known violation's ceiling bounds, per gate, as [report field, baseline measure]: what the scale bench
 * and read-budgets.test.ts compare (`knownCeilingProblems`). A ceiling records these and nothing else, so the ledger
 * tracks only values a gate reads (red team gates round 4, L6).
 */
export const CEILING_MEASURES = {
  growth: [
    ["statements", "executions"],
    ["vmSteps", "vmSteps"],
  ],
  rows: [["rows", "rows"]],
  aggregated: [["aggregatedRows", "aggregatedRows"]],
  budget: [
    ["rows", "rows"],
    ["bytes", "bytes"],
  ],
};
const GATES = new Set([...Object.keys(CEILING_MEASURES), "write"]);

/** The name of an entry's `excuse` sequence, and of the log of one of its tiers: the ledger's sequences. */
const excuseName = (name, gate) => `${name} (${gate})`;
const tierName = (name, gate, tier) => `${name} (${gate}) at ${tier}`;

/**
 * What an entry of a known-violations file is excused for, B of its `excuse` sequence: the `phase` it is attributed to
 * (it fails once CURRENT_PHASE passes it) and `onlyAt`, the one tier it is checked at (null or none: every tier). The
 * issue and the note are the events' `issue` and `reason`. They are a sequence like every other value, so moving the
 * phase out or the tier away is an event the history keeps (red team ledger3, I-L2).
 */
export function scopeOf(entry) {
  const { phase, onlyAt } = fold(entry?.excuse).values;
  return { phase, onlyAt: onlyAt ?? undefined };
}

/** The entries of a known-violations file that still excuse a gate: one whose every tier ends in a tombstone has left. */
export function liveViolations(known) {
  return Object.fromEntries(
    Object.entries(known).flatMap(([name, entries]) => {
      const live = entries.filter((entry) => {
        const logs = Object.values(isObject(entry.at) ? entry.at : {});
        return logs.length === 0 || logs.some((log) => !fold(log).retired);
      });
      return live.length > 0 ? [[name, live]] : [];
    }),
  );
}

/** What a known violation's tier holds, by report field (`statements`, `vmSteps`, ...): B of its log, undefined if it has left. */
export function ceilingOf(entry, tier) {
  const log = entry.at?.[tier];
  if (!Array.isArray(log)) return undefined;
  const { values, retired } = fold(log);
  if (retired) return undefined;
  return Object.fromEntries(
    (CEILING_MEASURES[entry.gate] ?? []).flatMap(([field, measure]) =>
      values[measure] === undefined ? [] : [[field, values[measure]]],
    ),
  );
}

/**
 * R1 for a known scale violation's tier (`at[tier]`): a run at the same tier, the same seeded data, holds the work it
 * was recorded at within the work baseline's tolerance, in both directions. Above it, the case grew (red team F4:
 * without a bound a listed case could grow two or three times further and still read as "known"); below it, the record
 * is stale and would hide the next growth up to its old value, as a stale baseline does. Returns the problems for one
 * case; `now` is its work at `tier` by report field.
 */
export function knownCeilingProblems(name, entry, tier, now, tolerance = repositoryTolerance()) {
  const measures = CEILING_MEASURES[entry.gate];
  if (!measures) return [];
  const recorded = ceilingOf(entry, tier);
  if (!recorded)
    return [
      `${name}: the known ${entry.gate} violation has no recorded ceiling at ${tier}; record it (scale-compare.mjs --record-ceilings)`,
    ];
  const problems = [];
  for (const [field, measure] of measures) {
    if (now[field] === undefined) continue;
    if (recorded[field] === undefined) {
      problems.push(`${name}: the known ${entry.gate} violation records no ${measure} at ${tier}`);
      continue;
    }
    const { low, high } = toleranceBand(measure, recorded[field], tolerance);
    if (now[field] > high)
      problems.push(
        `${name}: the known ${entry.gate} violation grew past its recorded ceiling at ${tier}: ${measure} ${now[field]}, recorded ${recorded[field]} (allowed up to ${high})`,
      );
    else if (now[field] < low)
      problems.push(
        `${name}: the known ${entry.gate} violation is below its recorded ceiling at ${tier}: ${measure} ${now[field]}, recorded ${recorded[field]} (allowed down to ${low}); record it (scale-compare.mjs --record-ceilings)`,
      );
  }
  return problems;
}

/**
 * The events a report owes a known-violations file, appended to the tier's log of each known growth, rows, aggregated
 * or budget violation, for every tier above S the report has: the measures that left the band (or have no value yet),
 * with `reason` and `issue`. Returns the updated file and the refusals.
 */
export function recordCeilingMoves(
  known,
  tiers,
  { reason, issue, conflicts = new Set() } = {},
  tolerance = repositoryTolerance(),
) {
  const refusals = [];
  const updated = JSON.parse(JSON.stringify(known));
  for (const [name, entries] of Object.entries(updated))
    for (const entry of entries) {
      if (entry.gate === "write") continue;
      for (const [tier, work] of Object.entries(tiers(name, entry))) {
        if (fold(entry.at?.[tier]).retired) continue;
        const recorded = fold(entry.at?.[tier]).values;
        const values = Object.fromEntries(
          (CEILING_MEASURES[entry.gate] ?? []).flatMap(([field, measure]) =>
            work[field] === undefined ? [] : [[measure, work[field]]],
          ),
        );
        const sequence = tierName(name, entry.gate, tier);
        const to = movedTo(recorded, values, Object.keys(values), tolerance, (measure) =>
          conflicts.has(conflictKey(sequence, measure)),
        );
        if (Object.keys(to).length === 0) continue;
        if (!explained(reason, issue)) {
          refusals.push(
            `${name} (${entry.gate}) at ${tier}: ${Object.keys(to).join(", ")} moved beyond the band; pass --reason and --issue=#n`,
          );
          continue;
        }
        (entry.at ??= {})[tier] = [...(entry.at[tier] ?? []), { to, issue, reason: reason.trim() }];
      }
    }
  return { knownViolations: updated, refusals };
}

/** The versions `(measuredWith)` holds. */
const VERSIONS = new Set(["node", "sqlite"]);

/** The problems of one value of a sequence of `measures`: a count, a hash for `result` and `fixture`, a version for `node` and `sqlite`. */
function valueProblem(measures, measure, value) {
  if (!measures.includes(measure)) return `is not a measure of this sequence (${measures.join(", ")})`;
  if (measure === "phase")
    return Number.isInteger(value) && value >= 0 && value <= LAST_PHASE
      ? undefined
      : `${shown(value)} is not a phase (an integer from 0 to ${LAST_PHASE}, the last)`;
  if (measure === "onlyAt")
    return value === null || (typeof value === "string" && value !== "")
      ? undefined
      : `${shown(value)} is not a tier name (or null: every tier)`;
  if (VERSIONS.has(measure))
    return typeof value === "string" && value !== "" ? undefined : `${shown(value)} is not a version`;
  if (HASHED.has(measure))
    return typeof value === "string" && HASH.test(value) ? undefined : `${shown(value)} is not a 32-digit hash`;
  return isCount(value) ? undefined : `${shown(value)} is not a count (a non-negative integer)`;
}

function bandProblem(measure, value) {
  if (!WORK_MEASURES.includes(measure)) return `is not a measure with a band`;
  if (!isObject(value) || Object.keys(value).some((key) => !["factor", "cap", "slack"].includes(key)))
    return "is { factor, cap, slack }";
  const { factor, cap, slack } = value;
  return typeof factor === "number" && factor >= 0 && Number.isFinite(factor) && isCount(cap) && isCount(slack)
    ? undefined
    : "needs a factor (a number from 0), a cap and a slack (counts)";
}

/**
 * The sequences of a work baseline with the values each may hold: a case's log (its counts and `result`), and the three
 * meta sequences.
 */
const baselineLogs = (file) =>
  Object.entries(isObject(file) ? file : {})
    .filter(([, log]) => Array.isArray(log))
    .map(([name, log]) => ({
      name,
      log,
      valueProblem:
        name === TOLERANCE
          ? bandProblem
          : (measure, value) => valueProblem(META_MEASURES[name] ?? CASE_MEASURES, measure, value),
    }));

/**
 * R3 for the work baseline at file level: a table of sequences, the three meta sequences present, each log a non-empty
 * list of distinct events, and a band for every measure that has one (B of `(tolerance)`). The events themselves are
 * judged where the history says which are new (`baselineEventProblems`).
 */
function baselineProblems(file) {
  if (!isObject(file)) return ['the file needs { <case>: [ events ], "(tolerance)": [ ... ], ... }'];
  const problems = [];
  for (const name of Object.keys(META_MEASURES))
    if (!Array.isArray(file[name])) problems.push(`${name}: the ledger needs this sequence`);
  for (const [name, log] of Object.entries(file)) {
    if (name.startsWith("(") && !isMeta(name)) {
      problems.push(`${name}: a sequence in parentheses is one of ${Object.keys(META_MEASURES).join(", ")}`);
      continue;
    }
    problems.push(...logShapeProblems(name, log));
  }
  const tolerance = toleranceOf(file);
  for (const measure of WORK_MEASURES)
    if (Array.isArray(file[TOLERANCE]) && tolerance[measure] === undefined)
      problems.push(`${TOLERANCE}: no band for ${measure}`);
  return problems;
}

/** R3 for the events of the work baseline that `isOld(sequence, event)` says no ancestor holds: each must be valid. */
const baselineEventProblems = (file, isOld) =>
  baselineLogs(file).flatMap(({ name, log, valueProblem: value }) =>
    eventsProblems(name, log, value, (event) => !isOld(name, event)),
  );

/**
 * The sequences of a known-violations file: each entry's `excuse` (`<case> (<gate>)`) and the log of each of its tiers
 * (`<case> (<gate>) at <tier>`), with the values each may hold.
 */
const ceilingLogs = (file) =>
  Object.entries(isObject(file) ? file : {}).flatMap(([name, entries]) =>
    (Array.isArray(entries) ? entries : []).filter(isObject).flatMap((entry) => {
      const measures = (CEILING_MEASURES[entry.gate] ?? []).map(([, measure]) => measure);
      return [
        ...(Array.isArray(entry.excuse)
          ? [
              {
                name: excuseName(name, entry.gate),
                log: entry.excuse,
                valueProblem: (measure, value) => valueProblem(EXCUSE_MEASURES, measure, value),
              },
            ]
          : []),
        ...Object.entries(isObject(entry.at) ? entry.at : {})
          .filter(([, log]) => Array.isArray(log))
          .map(([tier, log]) => ({
            name: tierName(name, entry.gate, tier),
            log,
            valueProblem: (measure, value) => valueProblem(measures, measure, value),
          })),
      ];
    }),
  );

/**
 * R3 for a known-violations file (scale-known-violations.json, read-budget-known-growth.json) at file level: a table of
 * cases, each a list of entries { gate, excuse: [ events ], at: { <tier>: [ events ] } }. An entry is a sequence like
 * the rest: `excuse` holds its phase and `onlyAt` as events whose `issue` and `reason` say why the gate is excused (a new
 * exemption from its gate says why), so changing any of them is an event the history keeps.
 *
 * - An entry listed twice under one case and gate: every reader takes one of the two (red team round 3, H1).
 * - An entry whose `excuse` has no phase, or a phase beyond LAST_PHASE: it would never end (red team ledger3, I-L2).
 * - An `onlyAt` that names no tier of the entry's `at` (round 5, L3).
 * - Every log a non-empty list of distinct events. The events' values are judged where the history says which are new
 *   (`ceilingEventProblems`): a measure its gate does not compare (CEILING_MEASURES), a value that is not a count
 *   (round 4, H1, L6).
 */
function ceilingProblems(file) {
  if (!isObject(file)) return ["the file needs { <case>: [ { gate, excuse, at } ] }"];
  const problems = [];
  for (const [name, entries] of Object.entries(file)) {
    if (!Array.isArray(entries)) {
      problems.push(`${name}: must be a list of entries`);
      continue;
    }
    const seen = new Set();
    for (const entry of entries) {
      if (!isObject(entry) || !GATES.has(entry.gate)) {
        problems.push(`${name}: ${JSON.stringify(entry?.gate)} is not a gate (${[...GATES].join(", ")})`);
        continue;
      }
      const where = `${name} (${entry.gate})`;
      if (seen.has(entry.gate)) problems.push(`${where}: listed twice; a case has one entry per gate`);
      seen.add(entry.gate);
      problems.push(...logShapeProblems(`${where} excuse`, entry.excuse));
      const { phase, onlyAt } = scopeOf(entry);
      const phased = phaseProblem(phase);
      if (phased) problems.push(`${where}: ${phased}`);
      if (onlyAt !== undefined && !(isObject(entry.at) && Object.hasOwn(entry.at, onlyAt)))
        problems.push(`${where}: onlyAt ${JSON.stringify(onlyAt)} must name a tier of its at`);
      if (entry.at !== undefined && !isObject(entry.at)) problems.push(`${where}: at must be { <tier>: [ events ] }`);
      for (const [tier, log] of Object.entries(isObject(entry.at) ? entry.at : {}))
        problems.push(...logShapeProblems(`${where} at ${tier}`, log));
    }
  }
  return problems;
}

/** R3 for the events of a known-violations file that `isOld(sequence, event)` says no ancestor holds: each must be valid. */
const ceilingEventProblems = (file, isOld) =>
  ceilingLogs(file).flatMap(({ name, log, valueProblem: value }) =>
    eventsProblems(name, log, value, (event) => !isOld(name, event)),
  );

/** The sequences of a file, by name: a work baseline's table, or a known-violations file's excuses and tiers. */
const sequencesOf = (logs) => (file) => new Map(logs(file).map(({ name, log }) => [name, log]));

/**
 * The format before the ledger (#659, the ledger card): a baseline of `cases` with `raised` and `lowered` records, and
 * known violations whose tiers hold plain values. A record is read as the event it became: the measure it reached, the
 * issue and the reason. An ancestor version in that format that the migration did not cover (a branch that forked
 * before it) is judged by whether the head still holds every record's reason (`legacyProblems`).
 */
const legacyBaseline = (file) => isObject(file) && isObject(file.cases);
const legacyCeilings = (file) =>
  isObject(file) &&
  Object.values(file).some(
    (entries) =>
      Array.isArray(entries) &&
      entries.some(
        (entry) =>
          isObject(entry) &&
          (Array.isArray(entry.raised) ||
            Array.isArray(entry.lowered) ||
            Object.values(isObject(entry.at) ? entry.at : {}).some(isObject)),
      ),
  );
const recordsOf = (sequence, list, tier) =>
  (Array.isArray(list) ? list : [])
    .filter((record) => isObject(record) && (tier === undefined || record.tier === tier))
    .map((record) => ({
      sequence,
      measure: record.measure,
      to: record.to,
      issue: record.issue,
      reason: record.reason,
    }));
const legacyBaselineRecords = (file) => [
  ...Object.entries(isObject(file?.cases) ? file.cases : {}).flatMap(([name, entry]) => [
    ...recordsOf(name, entry?.raised),
    ...recordsOf(name, entry?.lowered),
  ]),
  ...(Array.isArray(file?.retired) ? file.retired : [])
    .filter(isObject)
    .map((entry) => ({ sequence: entry.name, retired: true, issue: entry.issue, reason: entry.reason })),
];
const legacyCeilingRecords = (file) =>
  Object.entries(isObject(file) ? file : {}).flatMap(([name, entries]) =>
    (Array.isArray(entries) ? entries : [])
      .filter(isObject)
      .flatMap((entry) =>
        [
          ...new Set([...(entry.raised ?? []), ...(entry.lowered ?? [])].filter(isObject).map((record) => record.tier)),
        ].flatMap((tier) => [
          ...recordsOf(`${name} (${entry.gate}) at ${tier}`, entry.raised, tier),
          ...recordsOf(`${name} (${entry.gate}) at ${tier}`, entry.lowered, tier),
        ]),
      ),
  );

/**
 * The legacy `records` an older version held, that `head` (a table of sequences) no longer holds: each record must be
 * an event of its sequence with the same issue and reason that reaches the same value (or, for a retired case, a
 * tombstone with them). O(records) with one pass over the head's events.
 */
export function legacyProblems(records, head) {
  const held = new Set();
  for (const [name, log] of head)
    for (const event of log)
      if (isTombstone(event)) held.add(JSON.stringify([name, null, null, event.issue, event.reason]));
      else if (isObject(event.to))
        for (const [measure, value] of Object.entries(event.to))
          held.add(JSON.stringify([name, measure, value, event.issue, event.reason]));
  return records
    .filter(
      ({ sequence, measure, to, issue, reason, retired }) =>
        !held.has(JSON.stringify([sequence, retired ? null : measure, retired ? null : to, issue, reason])),
    )
    .map(
      ({ sequence, measure, to, issue }) =>
        `${sequence}: a record of the earlier format (${measure === undefined ? "retired" : `${measure} -> ${to}`}, ${issue}) is not an event of the head's log; migrate the branch's records into the ledger (docs/testing.md)`,
    );
}

/**
 * The record files, with how each reads: its table of sequences, its R3 at file level (`problems`) and for the events no
 * ancestor holds (`newEventProblems(file, isOld)`), and the format before the ledger.
 */
export const LEDGER_FILES = [
  {
    path: "packages/storage/bench/work-baseline.json",
    sequences: sequencesOf(baselineLogs),
    problems: baselineProblems,
    newEventProblems: baselineEventProblems,
    isLegacy: legacyBaseline,
    legacyRecords: legacyBaselineRecords,
  },
  {
    path: "packages/storage/bench/scale-known-violations.json",
    sequences: sequencesOf(ceilingLogs),
    problems: ceilingProblems,
    newEventProblems: ceilingEventProblems,
    isLegacy: legacyCeilings,
    legacyRecords: legacyCeilingRecords,
  },
  {
    path: "packages/storage/bench/read-budget-known-growth.json",
    sequences: sequencesOf(ceilingLogs),
    problems: ceilingProblems,
    newEventProblems: ceilingEventProblems,
    isLegacy: legacyCeilings,
    legacyRecords: legacyCeilingRecords,
  },
];

/** Parses a known-violations file, refusing one with problems (R3); the entries that left are in it, `liveViolations` drops them. */
export function readKnownViolations(text, label = "scale-known-violations.json") {
  const knownViolations = JSON.parse(text);
  const problems = ceilingProblems(knownViolations);
  if (problems.length > 0) throw new Error(`${label}: ${problems.join("; ")}`);
  return knownViolations;
}

/** Parses the work baseline, refusing one with problems (R3). */
export function readLedger(text, label = "work-baseline.json") {
  const ledger = JSON.parse(text);
  const problems = baselineProblems(ledger);
  if (problems.length > 0) throw new Error(`${label}: ${problems.join("; ")}`);
  return ledger;
}
