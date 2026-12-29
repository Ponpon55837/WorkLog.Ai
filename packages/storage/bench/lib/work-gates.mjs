import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import {
  PENDING,
  canonical,
  conflictKey,
  conflictSequence,
  eventsProblems,
  foldLog,
  isTombstone,
  isValid,
  logShapeProblems,
} from "./ledger.mjs";

/**
 * @typedef {import("./ledger.mjs").LedgerEvent} LedgerEvent
 * @typedef {import("./ledger.mjs").Sequences} Sequences
 * @typedef {import("./ledger.mjs").Valid} Valid
 * @typedef {{ executions?: number, rows?: number, bytes?: number, vmSteps?: number, changes?: number, appliesToUnits?: number, ftsSegments?: number, lockTransactions?: number, lockExecutions?: number, lockVmSteps?: number, aggregatedRows?: number, result?: string }} WorkValues
 * @typedef {keyof WorkValues} CaseMeasure a measure of a case: its counts and `result`
 * @typedef {Exclude<CaseMeasure, "result">} WorkMeasure a measure that is a count (`result` is a hash)
 * @typedef {(measure: string, value: unknown) => string | undefined} ValueProblem
 * @typedef {{ name: string, log: LedgerEvent[], valueProblem: ValueProblem, defines: string[], lacks?: (measure: string) => string }} SequenceLog a sequence of a ledger file with the values it may hold
 * @typedef {{ factor: number, cap: number, slack: number }} Band
 * @typedef {Record<string, Band>} Tolerance
 * @typedef {Record<string, LedgerEvent[]>} Ledger the work baseline: a table of sequences (a case's name, or `(tolerance)`, `(measuredWith)`, `(fixture)`)
 * @typedef {{ version: string }} WorkClock
 * @typedef {{ node: string, sqlite: string | undefined }} Engine
 * @typedef {{ fixture: string, sessions: number }} Fixture
 * @typedef {{ statements?: number, vmSteps?: number, rows?: number, aggregatedRows?: number, bytes?: number }} ScaleWork
 * @typedef {{ gate: string, excuse: LedgerEvent[], at?: Record<string, LedgerEvent[]> }} KnownScaleViolation `excuse` holds the entry's phase and `onlyAt` tier as events; their `issue` and `reason` say why the gate is excused
 * @typedef {Record<string, KnownScaleViolation[]>} KnownViolations
 * @typedef {{ sequence: string, measure?: string, to?: unknown, issue?: string, reason?: string, retired?: boolean }} LegacyRecord
 * @typedef {{
 *   path: string,
 *   sequences: (file: unknown) => Sequences,
 *   valid: (file: unknown) => Valid,
 *   problems: (file: unknown) => string[],
 *   newEventProblems: (file: unknown, isOld: (sequence: string, event: unknown) => boolean) => string[],
 *   isLegacy: (file: unknown) => boolean,
 *   legacyRecords: (file: unknown) => LegacyRecord[],
 * }} LedgerFile
 */

// The read-work gates shared by the scale bench, scale-compare, the read-paths work baseline and its history check
// (docs/testing.md, "讀取工作量"). The records are ledgers (lib/ledger.mjs): sequences of events whose last value is the
// value to hold; the tolerances, the Node the values were measured with and the seeded data's hash are sequences too,
// so editing a file cannot widen a band without an event the history keeps.

/**
 * The phase of the 1.8 redesign (#659) in progress. A known violation or listed growth attributed to an earlier phase
 * has outlived the phase that was to remove it and fails (scale.bench.mjs, window-registry.test.ts); raise this in the
 * commit that closes a phase.
 */
export const CURRENT_PHASE = 4;

/**
 * The last phase of the redesign (#659 names phases 0 to 5). A phase is in CURRENT_PHASE..LAST_PHASE: an entry
 * attributed to a phase beyond the last would never end, whatever the current phase becomes.
 */
export const LAST_PHASE = 5;

/**
 * Why `phase` is not a phase an entry can be attributed to, or undefined: an integer, at most LAST_PHASE.
 * @param {unknown} phase
 * @returns {string | undefined}
 */
export function phaseProblem(phase) {
  if (typeof phase !== "number" || !Number.isInteger(phase)) return `has no phase (an integer)`;
  return phase > LAST_PHASE
    ? `phase ${phase} is beyond the last phase (${LAST_PHASE}), so it would never end`
    : undefined;
}

/**
 * Why an entry attributed to `phase` no longer holds, or undefined.
 * @param {unknown} phase
 * @param {number} [current] the phase in progress; only a test passes another
 * @returns {string | undefined}
 */
export function phaseEnded(phase, current = CURRENT_PHASE) {
  const problem = phaseProblem(phase);
  if (problem) return problem;
  return typeof phase === "number" && phase < current
    ? `phase ${phase} has ended (the current phase is ${current})`
    : undefined;
}

/** Two tiers of one case: a bounded read runs the same statements, and its VM steps stay within 1.25 x + 500. */
export const GROWTH = /** @type {{ executionsSlack: number, vmFactor: number, vmSlack: number }} */ ({
  executionsSlack: 2,
  vmFactor: 1.25,
  vmSlack: 500,
});

/** The counts the work baseline records for a case: what one read does to the database. */
export const BASELINE_MEASURES = /** @type {WorkMeasure[]} */ ([
  "executions",
  "rows",
  "bytes",
  "vmSteps",
  "changes",
  "appliesToUnits",
  "ftsSegments",
  "lockTransactions",
  "lockExecutions",
  "lockVmSteps",
]);

/**
 * The measures of the work done under the write lock (#680) and the count whose band each takes, so the `(tolerance)`
 * sequence holds none of its own: the two counts exactly, as `executions`, and `lockVmSteps` as `vmSteps`.
 * @type {ReadonlyMap<string, string>}
 */
const LOCK_BAND = new Map([
  ["lockTransactions", "executions"],
  ["lockExecutions", "executions"],
  ["lockVmSteps", "vmSteps"],
]);

/** Every count with a band of its own: the baseline's, the lock measures apart, and `aggregatedRows` (the rows an exact COUNT(*) aggregated; only the scale bench's ceilings bound it). */
export const WORK_MEASURES = /** @type {WorkMeasure[]} */ ([
  ...BASELINE_MEASURES.filter((measure) => !LOCK_BAND.has(measure)),
  "aggregatedRows",
]);

/** The measures of a case's events: its counts, and `result` (the hash of what the read returned), compared exactly. */
const CASE_MEASURES = /** @type {CaseMeasure[]} */ ([...BASELINE_MEASURES, "result"]);

export const TOLERANCE = "(tolerance)";
export const MEASURED_WITH = "(measuredWith)";
export const FIXTURE = "(fixture)";
/** The sequences of the work baseline that are not cases, and the measures each holds. */
const META_MEASURES = {
  [TOLERANCE]: WORK_MEASURES,
  [MEASURED_WITH]: ["node", "sqlite"],
  [FIXTURE]: ["fixture", "sessions"],
};

/**
 * The tiers each CI job owes (the table of the scale workflows): `scale-m` measures S and M, `scale-l` S and L. Here, not
 * in lib/scale-gates.mjs, because the tiers a known-violations file may log ceilings for are the ones of this table.
 */
export const JOB_TIERS = /** @type {Record<string, string[]>} */ ({ "scale-m": ["S", "M"], "scale-l": ["S", "L"] });

/** The measures an entry's `excuse` sequence must hold: the phase it is attributed to. */
const EXCUSE_REQUIRED = ["phase"];
/** The measures an `excuse` may hold: those, and the one tier it is checked at. */
const EXCUSE_MEASURES = [...EXCUSE_REQUIRED, "onlyAt"];

/**
 * The one table of "must have a value": the measures B(s) must hold, so that the sequence s may not retire, keyed by the
 * name of a meta sequence. A Map, so a case named `constructor` is not found on a prototype; a case, a tier and an
 * `excuse` are in no row by name, because their names are free text: a case may be called `excuse`. A case or a tier
 * holds none by rule and may retire; an excuse holds `EXCUSE_REQUIRED`, asked by its kind (`ceilingLogs`), not by a name.
 * `--retire` (planLedgerUpdate) and the file check (`definedProblems`) both read this, and `isMeta` is its key set.
 * @type {ReadonlyMap<string, string[]>}
 */
const MUST_HOLD = new Map(Object.entries(META_MEASURES));
const mustHold = (/** @type {string} */ name) => MUST_HOLD.get(name) ?? [];
const isMeta = (/** @type {string} */ name) => MUST_HOLD.has(name);

/**
 * A property of a table keyed by case name, or undefined: never one that the table inherits (`constructor`).
 * @template T
 * @param {Record<string, T>} table
 * @param {string} name
 * @returns {T | undefined}
 */
export function own(table, name) {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/**
 * Sets the property `name` of a table keyed by case name, as an own property. `table[name] = value` with the name
 * `__proto__` replaces the table's prototype instead and the entry is gone, without an error (RT7-L5): a case may be
 * called `__proto__` as it may be called `constructor`, and `own` reads back what this writes.
 * @template T
 * @param {Record<string, T>} table
 * @param {string} name
 * @param {T} value
 * @returns {void}
 */
export function setOwn(table, name, value) {
  Object.defineProperty(table, name, { value, enumerable: true, configurable: true, writable: true });
}

/**
 * B of the work baseline's sequence `name` (a case, or one of the three meta sequences): lib/ledger.mjs `foldLog` with
 * the values that sequence may hold (`baselineValueProblem`), the same predicate R3 and R2b ask.
 * @param {string} name
 * @param {unknown} log
 */
export const fold = (name, log) => foldLog(log, baselineValueProblem(name));

/**
 * B of an `excuse` sequence of a known-violations file.
 * @param {unknown} log
 */
export const foldExcuse = (log) => foldLog(log, excuseValueProblem);

/**
 * B of the log of one tier of a known violation of `gate`.
 * @param {string} gate
 * @param {unknown} log
 */
export const foldTier = (gate, log) => foldLog(log, tierValueProblem(gate));

/**
 * Why `big` did more SQL work than `small` (two tiers of one case), or undefined. VM steps only when both have them.
 * @param {{ statements: number, vmSteps?: number }} small
 * @param {{ statements: number, vmSteps?: number }} big
 * @returns {string | undefined}
 */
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
 * @param {{ rows: number, vmSteps?: number }} small
 * @param {{ rows: number, vmSteps?: number }} large
 * @param {string} largest
 * @returns {string | undefined}
 */
export function finalizeWorkGrowth(small, large, largest) {
  const grew = [];
  if (large.rows !== small.rows) grew.push(`rows ${small.rows} at S, ${large.rows} at ${largest}`);
  if (small.vmSteps !== undefined && large.vmSteps !== small.vmSteps)
    grew.push(`VM steps ${small.vmSteps} at S, ${large.vmSteps} at ${largest}`);
  return grew.length > 0 ? grew.join("; ") : undefined;
}

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/**
 * A recorded or measured amount of work: a non-negative safe integer (red team gates round 4, H1).
 * @param {unknown} value
 * @returns {value is number}
 */
const isCount = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** @param {unknown} value */
const shown = (value) => (typeof value === "number" ? String(value) : JSON.stringify(value));
const HASH = /^[0-9a-f]{32}$/;
/** What `result` and `fixture` are: hashes, compared exactly. */
const HASHED = new Set(["result", "fixture"]);

/**
 * The tolerance table of a baseline: B of every measure of its `(tolerance)` sequence.
 * @param {any} file
 * @returns {Tolerance}
 */
export function toleranceOf(file) {
  return fold(TOLERANCE, file?.[TOLERANCE]).values;
}

/**
 * Allowed difference between a recorded value and a measurement of the same case on the same data, per measure:
 * `factor` of the recorded value, at most `cap`, plus `slack`, in the `(tolerance)` sequence of work-baseline.json. The
 * counts are exact (the seeded data, ids and clock measured the same values in every run, full CPU load included,
 * docs/testing.md); VM steps keep a small band so a change of a few steps needs no event, and its cap keeps the band
 * from growing with the case: one extra full scan of 5,000 Sessions inside an existing statement costs 15,511 to 20,010
 * steps, above the widest band (5,050). `baseline` must be a count: a string made `+` concatenate ("5000" + 150).
 * @param {string} measure
 * @param {unknown} baseline
 * @param {Tolerance} tolerance
 * @returns {{ low: number, high: number }}
 */
export function toleranceBand(measure, baseline, tolerance) {
  if (!isCount(baseline)) throw new TypeError(`${measure}: ${shown(baseline)} is not a count (a non-negative integer)`);
  const banded = LOCK_BAND.get(measure) ?? measure;
  const band = tolerance?.[banded];
  if (band === undefined) throw new TypeError(`${measure}: the (tolerance) sequence has no band for it`);
  // The width w = min(ceil(baseline x factor), cap) + slack is in [0, infinity) exactly when the band is a valid one:
  // the one predicate (bandProblem) that R3 and B ask of the (tolerance) sequence; a table of another shape is a throw.
  const problem = bandProblem(banded, band);
  if (problem !== undefined) throw new TypeError(`${measure}: the band ${JSON.stringify(band)} ${problem}`);
  const width = Math.min(Math.ceil(baseline * band.factor), band.cap) + band.slack;
  return { low: baseline - width, high: baseline + width };
}

const BASELINE_FILE = fileURLToPath(new URL("../work-baseline.json", import.meta.url));
/**
 * The tolerance of this checkout's work-baseline.json, for the callers that hold no baseline of their own.
 * @returns {Tolerance}
 */
export function repositoryTolerance() {
  return toleranceOf(JSON.parse(readFileSync(BASELINE_FILE, "utf8")));
}

/**
 * Whether `value` is beyond the band of the recorded `was`; `result` is held to equality.
 * @param {string} measure
 * @param {unknown} was
 * @param {unknown} value
 * @param {Tolerance} tolerance
 * @returns {boolean}
 */
export function movedBeyond(measure, was, value, tolerance) {
  if (HASHED.has(measure)) return value !== was;
  const { low, high } = toleranceBand(measure, was, tolerance);
  const measured = Number(value);
  return measured < low || measured > high;
}

const ISSUE = /^#\d+$/;

/**
 * What a pending deadline is checked against: the repository's package.json version.
 * @param {string} repositoryRoot
 * @returns {WorkClock}
 */
export function workClock(repositoryRoot) {
  const { version } = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  return { version };
}
const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * @param {string} left
 * @param {string} right
 */
function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** The first release of the minor line after `version`'s: 1.7.28 -> 1.8.0. */
/** @param {string} version */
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
 * @param {string} name
 * @param {unknown} pending
 * @param {WorkClock} clock
 * @returns {string | undefined}
 */
export function pendingProblem(name, pending, { version }) {
  if (pending === undefined) return undefined;
  const shape = `an event with pending: { until: "<release x.y.z, at most ${nextMinor(version)}>" }, an issue and a reason`;
  if (typeof pending !== "object" || pending === null) return `${name}: pending must be an object (${shape})`;
  const { reason, issue, until } = /** @type {Record<string, unknown>} */ (pending);
  if (typeof reason !== "string" || reason.trim() === "" || typeof issue !== "string" || !ISSUE.test(issue))
    return `${name}: pending needs a reason and an issue (${shape})`;
  if (typeof until !== "string" || !VERSION.test(until)) return `${name}: pending needs a release deadline (${shape})`;
  if (compareVersions(version, until) >= 0)
    return `${name}: pending ended at ${until} (${reason}, ${issue}); re-record the case or remove the mark`;
  if (compareVersions(until, nextMinor(version)) > 0)
    return `${name}: pending until ${until} outlives the next minor release ${nextMinor(version)} (${shape})`;
  return undefined;
}

/**
 * `pendingProblem` for every case of a baseline.
 * @param {unknown} baseline
 * @param {WorkClock} clock
 * @returns {string[]}
 */
export function pendingProblems(baseline, clock) {
  return Object.entries(baseline ?? {}).flatMap(([name, log]) => {
    const { pending } = name.startsWith("(") ? {} : fold(name, log);
    return pendingProblem(name, pending, clock) ?? [];
  });
}

/**
 * R1 for the work baseline: compares the measured cases with B of each case's sequence, in both directions. A value
 * above its band is a regression, below it a stale record (it would hide the next regression up to the old value),
 * a different `result` a changed answer; a measure or case on one side only is listed. A pending case may be stale
 * until its deadline (`pendingProblem`), but a regression fails it like any other. `only` (a `--case` run) names the
 * one case whose absence from the run is not a finding.
 * @param {Ledger} ledger
 * @param {Record<string, WorkValues>} measured
 * @param {WorkClock} clock
 * @param {string} [only]
 * @returns {{ regressions: string[], stale: string[], missing: string[] }}
 */
export function compareToLedger(ledger, measured, clock, only) {
  const tolerance = toleranceOf(ledger);
  const regressions = [];
  const stale = [];
  const missing = [];
  for (const [name, values] of Object.entries(measured)) {
    const log = own(ledger, name);
    if (!Array.isArray(log) || isMeta(name)) {
      missing.push(`${name}: measured but not in the ledger; add its first event (--update-baseline --reason --issue)`);
      continue;
    }
    const { values: recorded, retired, pending } = fold(name, log);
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
    if (!isMeta(name) && !Object.hasOwn(measured, name) && name !== only && !fold(name, log).retired)
      if (only === undefined)
        missing.push(`${name}: in the ledger but not measured; retire it (--update-baseline --retire)`);
  return { regressions, stale, missing };
}

/**
 * The Node and SQLite that measure VM steps: the run must be on the pair the `(measuredWith)` sequence holds.
 * @param {Ledger} ledger
 * @param {Engine} now
 * @returns {string | undefined}
 */
export function engineProblem(ledger, now) {
  const { node, sqlite } = fold(MEASURED_WITH, ledger[MEASURED_WITH]).values;
  return now.node === node && now.sqlite === sqlite
    ? undefined
    : `the ledger was measured with Node ${node} (SQLite ${sqlite}); this run uses Node ${now.node} (SQLite ${now.sqlite}). Run the work check on that exact Node, or append an event to ${MEASURED_WITH} (--update-baseline --reason --issue)`;
}

/**
 * The measures of a `to` that do not hold their recorded value: no value yet, one beyond its band, or one that
 * `conflicted` names (R2b: events of the history that no later event covers state other values, so the value is written
 * once more, by an event that covers them all). One rule for the check and the writer: valueConflicts (lib/ledger.mjs).
 * @param {Record<string, string | number | undefined>} recorded
 * @param {Record<string, string | number | undefined>} values
 * @param {readonly string[]} measures
 * @param {Tolerance} tolerance
 * @param {(measure: string) => boolean} [conflicted]
 * @returns {Record<string, string | number>}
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

/**
 * @param {string | undefined} reason
 * @param {string | undefined} issue
 */
const explained = (reason, issue) => Boolean(reason?.trim()) && ISSUE.test(issue ?? "");

/** The measures that follow the engine (the SQLite bundled with Node): a run on another engine may record only these. */
const ENGINE_MEASURES = ["vmSteps", "ftsSegments", "lockVmSteps"];

/**
 * The conflicts R2b found (`conflictKey`s) a write tool still owes an event, as it writes: `settle(sequence, measures)`
 * for the events it appends (every conflict of the sequence when `measures` is omitted, a tombstone's), `has(sequence)`
 * for whether the sequence has one, `left()` for the refusals of the conflicts no event settled.
 * @param {Iterable<string>} conflicts
 */
function conflictTally(conflicts) {
  const open = new Set(conflicts);
  const measureOf = (/** @type {string} */ key) => key.slice(key.lastIndexOf("|") + 1);
  return {
    has: (/** @type {string} */ sequence) => [...open].some((key) => conflictSequence(key) === sequence),
    /**
     * @param {string} sequence
     * @param {string[]} [measures]
     */
    settle(sequence, measures) {
      for (const key of [...open])
        if (conflictSequence(key) === sequence && (measures === undefined || measures.includes(measureOf(key))))
          open.delete(key);
    },
    left: () =>
      [...open].map(
        (key) =>
          `${conflictSequence(key)}: ${measureOf(key)} is left undecided by events no later event covers, and this run writes no event that states it; append one by hand`,
      ),
  };
}

/**
 * `--update-baseline`: appends to the ledger the events the measurement owes it, and nothing else. A measure inside the
 * band of its recorded value is not written, so steps inside the band cannot add up to a drift, unless `conflicts` (the
 * `conflictKey`s of valueConflicts, the same R2b the check applies) holds its (sequence, measure): then it is written
 * once more, so the new event covers the ones no event covers. A case's first event lists every measure, a later one
 * only the measures that left their band. Every event needs `reason` and `issue`. A case this run did not measure keeps
 * its log, unless `retire` names it: then its log ends with a tombstone, also when it is retired already and a conflict
 * puts the tombstone against another event (the new one covers both). A conflict on `pending` (the marks of two events
 * differ) is settled by re-recording the case: every measured value, no mark. A conflict this run writes no event for
 * is a refusal. Moving to another Node or SQLite, or to other seeded data, is an event of `(measuredWith)` or
 * `(fixture)`; in a run that moves the engine only the measures that follow it (`ENGINE_MEASURES`) may move, the rest
 * is recorded in a run on the ledger's engine. Returns the refusals; nothing is to be written when there are any.
 * @param {Ledger} ledger
 * @param {Record<string, WorkValues>} measured
 * @param {{ reason?: string, issue?: string, retire?: string[], clock: WorkClock, engine: Engine, fixture?: Fixture, conflicts?: Set<string> }} options
 * @returns {{ refusals: string[], ledger?: Ledger }}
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
  const owed = conflictTally(conflicts);
  /**
   * @param {string} name
   * @param {Partial<LedgerEvent>} event
   */
  const append = (name, event) => {
    // `append` runs only once `ok` holds: the issue and the reason are stated.
    const written = /** @type {LedgerEvent} */ ({ ...event, issue, reason: reason?.trim() });
    if ((own(next, name) ?? []).some((held) => canonical(held) === canonical(written)))
      refusals.push(`${name}: the log has this event already; give this one its own --reason`);
    else setOwn(next, name, [...(own(next, name) ?? []), written]);
  };
  const recordedEngine = fold(MEASURED_WITH, ledger[MEASURED_WITH]).values;
  const engineMoves = Object.entries(engine).some(([measure, value]) => recordedEngine[measure] !== value);
  /**
   * @param {string} name
   * @param {Record<string, unknown>} values
   * @param {string} what
   */
  const moveMeta = (name, values, what) => {
    const recorded = fold(name, own(ledger, name)).values;
    if (
      Object.entries(values).every(
        ([measure, value]) => recorded[measure] === value && !conflicts.has(conflictKey(name, measure)),
      )
    )
      return;
    if (!ok) refusals.push(`${what} moved from ${shown(recorded)} to ${shown(values)}; pass --reason and --issue=#n`);
    else {
      append(name, { to: values });
      owed.settle(name, Object.keys(values));
    }
  };
  moveMeta(MEASURED_WITH, engine, "the Node and SQLite");
  if (fixture !== undefined) moveMeta(FIXTURE, fixture, "the seeded data");
  for (const name of retire) {
    const state = fold(name, own(ledger, name));
    if (!Array.isArray(own(ledger, name)) || mustHold(name).length > 0)
      refusals.push(`--retire "${name}": not a case of the ledger`);
    else if (state.retired && !owed.has(name)) refusals.push(`--retire "${name}": already retired`);
    else if (Object.hasOwn(measured, name)) refusals.push(`--retire "${name}": still measured`);
    else if (!ok) refusals.push(`--retire "${name}" needs --reason and --issue=#n`);
    else {
      append(name, { retired: true });
      owed.settle(name);
    }
  }
  for (const [name, values] of Object.entries(measured)) {
    if (isMeta(name)) continue;
    const { values: recorded, pending } = fold(name, own(ledger, name));
    const pendingIssue = pendingProblem(name, pending, clock);
    if (pendingIssue) refusals.push(pendingIssue);
    for (const measure of CASE_MEASURES)
      if (values[measure] === undefined && recorded[measure] !== undefined)
        refusals.push(`${name}: ${measure} is recorded but was not measured`);
    const to = movedTo(recorded, values, CASE_MEASURES, tolerance, (measure) =>
      conflicts.has(conflictKey(name, measure)),
    );
    if (conflicts.has(conflictKey(name, PENDING)))
      for (const measure of CASE_MEASURES) if (values[measure] !== undefined) to[measure] = values[measure];
    if (Object.keys(to).length === 0) continue;
    const foreign = Object.keys(to).filter((measure) => !ENGINE_MEASURES.includes(measure));
    if (!ok)
      refusals.push(
        `${name}: ${Object.keys(to).join(", ")} ${Object.keys(recorded).length === 0 ? "are new" : "left the band"}; pass --reason and --issue=#n`,
      );
    else if (engineMoves && foreign.length > 0)
      refusals.push(
        `${name}: ${foreign.join(", ")} moved in a run on another Node or SQLite than the ledger's; only ${ENGINE_MEASURES.join(" and ")} follow the engine, so record the engine alone (a run that changes no product code), then the rest in a run on that engine`,
      );
    else {
      append(name, { to });
      owed.settle(name, [...Object.keys(to), PENDING]);
    }
  }
  if (ok) refusals.push(...owed.left());
  return refusals.length > 0 ? { refusals } : { refusals, ledger: next };
}

/**
 * The measures a known violation's ceiling bounds, per gate, as [report field, baseline measure]: what the scale bench
 * and read-budgets.test.ts compare (`knownCeilingProblems`). A ceiling records these and nothing else, so the ledger
 * tracks only values a gate reads (red team gates round 4, L6).
 */
export const CEILING_MEASURES = /** @type {Record<string, Array<[keyof ScaleWork, WorkMeasure]>>} */ ({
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
});
const GATES = new Set([...Object.keys(CEILING_MEASURES), "write"]);

/** The name of an entry's `excuse` sequence, and of the log of one of its tiers: the ledger's sequences. */
/**
 * @param {string} name
 * @param {string} gate
 */
const excuseName = (name, gate) => `${name} (${gate})`;
/**
 * @param {string} name
 * @param {string} gate
 * @param {string} tier
 */
const tierName = (name, gate, tier) => `${name} (${gate}) at ${tier}`;

/**
 * What an entry of a known-violations file is excused for, B of its `excuse` sequence: the `phase` it is attributed to
 * (it fails once CURRENT_PHASE passes it) and `onlyAt`, the one tier it is checked at (null or none: every tier). The
 * issue and the note are the events' `issue` and `reason`. They are a sequence like every other value, so moving the
 * phase out or the tier away is an event the history keeps (red team ledger3, I-L2).
 * @param {unknown} entry
 * @returns {{ phase: number | undefined, onlyAt: string | undefined }}
 */
export function scopeOf(entry) {
  const { phase, onlyAt } = foldExcuse(isObject(entry) ? entry.excuse : undefined).values;
  return { phase, onlyAt: onlyAt ?? undefined };
}

/**
 * The entries of a known-violations file that still excuse a gate: one whose every tier ends in a tombstone has left.
 * @param {KnownViolations} known
 * @returns {KnownViolations}
 */
export function liveViolations(known) {
  return Object.fromEntries(
    Object.entries(known).flatMap(([name, entries]) => {
      const live = entries.filter((entry) => {
        const logs = Object.values(isObject(entry.at) ? entry.at : {});
        return logs.length === 0 || logs.some((log) => !foldTier(entry.gate, log).retired);
      });
      return live.length > 0 ? [[name, live]] : [];
    }),
  );
}

/**
 * What a known violation's tier holds, by report field (`statements`, `vmSteps`, ...): B of its log, undefined if it has left.
 * @param {KnownScaleViolation} entry
 * @param {string} tier
 * @returns {ScaleWork | undefined}
 */
export function ceilingOf(entry, tier) {
  const log = entry.at?.[tier];
  if (!Array.isArray(log)) return undefined;
  const { values, retired } = foldTier(entry.gate, log);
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
 * @param {string} name
 * @param {KnownScaleViolation} entry
 * @param {string} tier
 * @param {ScaleWork} now
 * @param {Tolerance} [tolerance]
 * @returns {string[]}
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
 * with `reason` and `issue`. A tier that ends in a tombstone against an event no later event covers (a conflict) gets
 * another tombstone, which covers both. A conflict no appended event settles is a refusal. Returns the updated file and
 * the refusals.
 * @param {KnownViolations} known
 * @param {(name: string, entry: KnownScaleViolation) => Record<string, ScaleWork>} tiers
 * @param {{ reason?: string, issue?: string, conflicts?: Set<string> }} [options]
 * @param {Tolerance} [tolerance]
 * @returns {{ knownViolations: KnownViolations, refusals: string[] }}
 */
export function recordCeilingMoves(
  known,
  tiers,
  { reason, issue, conflicts = new Set() } = {},
  tolerance = repositoryTolerance(),
) {
  const refusals = [];
  const updated = JSON.parse(JSON.stringify(known));
  const ok = explained(reason, issue);
  const owed = conflictTally(conflicts);
  for (const [name, entries] of Object.entries(updated))
    for (const entry of entries) {
      if (entry.gate === "write") continue;
      for (const [tier, work] of Object.entries(tiers(name, entry))) {
        const sequence = tierName(name, entry.gate, tier);
        const { values: recorded, retired } = foldTier(entry.gate, entry.at?.[tier]);
        if (retired) {
          if (!owed.has(sequence)) continue;
          if (!ok)
            refusals.push(
              `${name} (${entry.gate}) at ${tier}: retired against a conflict; pass --reason and --issue=#n`,
            );
          else {
            entry.at[tier] = [...entry.at[tier], { retired: true, issue, reason: reason?.trim() }];
            owed.settle(sequence);
          }
          continue;
        }
        const values = Object.fromEntries(
          (CEILING_MEASURES[entry.gate] ?? []).flatMap(([field, measure]) =>
            work[field] === undefined ? [] : [[measure, work[field]]],
          ),
        );
        const to = movedTo(recorded, values, Object.keys(values), tolerance, (measure) =>
          conflicts.has(conflictKey(sequence, measure)),
        );
        if (Object.keys(to).length === 0) continue;
        if (!ok) {
          refusals.push(
            `${name} (${entry.gate}) at ${tier}: ${Object.keys(to).join(", ")} moved beyond the band; pass --reason and --issue=#n`,
          );
          continue;
        }
        (entry.at ??= {})[tier] = [...(entry.at[tier] ?? []), { to, issue, reason: reason?.trim() }];
        owed.settle(sequence, Object.keys(to));
      }
    }
  if (ok) refusals.push(...owed.left());
  return { knownViolations: updated, refusals };
}

/** The versions `(measuredWith)` holds. */
const VERSIONS = new Set(["node", "sqlite"]);

/** The problems of one value of a sequence of `measures`: a count, a hash for `result` and `fixture`, a version for `node` and `sqlite`. */
/**
 * @param {readonly string[]} measures
 * @param {string} measure
 * @param {unknown} value
 * @returns {string | undefined}
 */
function valueProblem(measures, measure, value) {
  if (!measures.includes(measure)) return `is not a measure of this sequence (${measures.join(", ")})`;
  if (measure === PENDING) return isObject(value) ? undefined : `${shown(value)} is not a mark (an object)`;
  if (measure === "phase")
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= LAST_PHASE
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

/** @type {ValueProblem} */
function bandProblem(measure, value) {
  if (!(/** @type {readonly string[]} */ (WORK_MEASURES).includes(measure))) return `is not a measure with a band`;
  if (!isObject(value) || Object.keys(value).some((key) => !["factor", "cap", "slack"].includes(key)))
    return "is { factor, cap, slack }";
  const { factor, cap, slack } = value;
  return typeof factor === "number" && factor >= 0 && Number.isFinite(factor) && isCount(cap) && isCount(slack)
    ? undefined
    : "needs a factor (a number from 0), a cap and a slack (counts)";
}

/**
 * What each kind of sequence may hold, the one rule of valid(s, e) (lib/ledger.mjs): a case's counts, `result` and its
 * `pending` mark; `(tolerance)` bands; the other two meta sequences their own measures; an `excuse` its phase and tier; a
 * tier of a known violation the measures its gate compares. B (`fold`), R2b and R3 all ask these.
 * @param {string} name
 * @returns {ValueProblem}
 */
function baselineValueProblem(name) {
  if (name === TOLERANCE) return bandProblem;
  const measures = MUST_HOLD.get(name) ?? [...CASE_MEASURES, PENDING];
  return (measure, value) => valueProblem(measures, measure, value);
}
/** @type {ValueProblem} */
const excuseValueProblem = (measure, value) => valueProblem(EXCUSE_MEASURES, measure, value);
/**
 * @param {string} gate
 * @returns {ValueProblem}
 */
function tierValueProblem(gate) {
  const measures = (CEILING_MEASURES[gate] ?? []).map(([, measure]) => measure);
  return (measure, value) => valueProblem(measures, measure, value);
}

/**
 * The one rule "B(s) is defined", for every sequence s of every ledger file (`logs` lists a file's sequences, each with
 * the measures it must hold in `defines`): after its last tombstone, B has a value for each of them, and a sequence with
 * no such measure still has a valid event to read (a log whose events are all invalid reads as nothing). A sequence
 * that ends in a tombstone holds none, so one with measures to hold (a meta sequence, an `excuse`) may not end in one:
 * must(s) => not retired(s) and B(s) holds defines(s). A case or a tier may retire. It is red in the file itself, not
 * only where a bench reads it (L runs on no pull request). O(events).
 * @param {(file: unknown) => SequenceLog[]} logs
 * @returns {(file: unknown) => string[]}
 */
const definedProblems = (logs) => (file) =>
  logs(file).flatMap(
    ({
      name,
      log,
      valueProblem: problem,
      defines,
      lacks = (/** @type {string} */ measure) => `no value for ${measure}`,
    }) => {
      const { values, retired, pending } = foldLog(log, problem);
      if (retired) return defines.length > 0 ? [`${name}: retired, but B must hold ${defines.join(", ")}`] : [];
      const lacking = defines
        .filter((measure) => values[measure] === undefined)
        .map((measure) => `${name}: ${lacks(measure)}`);
      const dead = defines.length === 0 && Object.keys(values).length === 0 && pending === undefined;
      // The reasons the events are refused are said here: the file is not read further when it is red at this level.
      return dead
        ? [`${name}: no valid event, so B reads nothing from it (${eventsProblems(name, log, problem).join("; ")})`]
        : lacking;
    },
  );

/**
 * The sequences of a work baseline with the values each may hold: a case's log, and the three meta sequences.
 * @param {unknown} file
 * @returns {SequenceLog[]}
 */
const baselineLogs = (file) =>
  Object.entries(isObject(file) ? file : {})
    .filter(([, log]) => Array.isArray(log))
    .map(([name, log]) => ({
      name,
      log,
      valueProblem: baselineValueProblem(name),
      defines: mustHold(name),
      ...(name === TOLERANCE ? { lacks: (/** @type {string} */ measure) => `no band for ${measure}` } : {}),
    }));

/**
 * R3 for the work baseline at file level: a table of sequences, the three meta sequences present, each log a non-empty
 * list of distinct events, and a band for every measure that has one (B of `(tolerance)`). The events themselves are
 * judged where the history says which are new (`baselineEventProblems`).
 * @param {unknown} file
 * @returns {string[]}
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
  problems.push(...definedProblems(baselineLogs)(file));
  return problems;
}

/**
 * R3 for the events of the work baseline that `isOld(sequence, event)` says no ancestor holds: each must be valid.
 * @param {unknown} file
 * @param {(sequence: string, event: unknown) => boolean} isOld
 * @returns {string[]}
 */
const baselineEventProblems = (file, isOld) =>
  baselineLogs(file).flatMap(({ name, log, valueProblem: value }) =>
    eventsProblems(name, log, value, (event) => !isOld(name, event)),
  );

/**
 * The sequences of a known-violations file: each entry's `excuse` (`<case> (<gate>)`) and the log of each of its tiers
 * (`<case> (<gate>) at <tier>`), with the values each may hold.
 * @param {unknown} file
 * @returns {SequenceLog[]}
 */
const ceilingLogs = (file) =>
  Object.entries(isObject(file) ? file : {}).flatMap(([name, entries]) =>
    (Array.isArray(entries) ? entries : []).filter(isObject).flatMap((entry) => [
      ...(Array.isArray(entry.excuse)
        ? [
            {
              name: excuseName(name, entry.gate),
              log: entry.excuse,
              valueProblem: excuseValueProblem,
              defines: EXCUSE_REQUIRED,
              lacks: (/** @type {string} */ measure) => `has no ${measure}`,
            },
          ]
        : []),
      ...Object.entries(isObject(entry.at) ? entry.at : {})
        .filter(([, log]) => Array.isArray(log))
        .map(([tier, log]) => ({
          name: tierName(name, entry.gate, tier),
          log,
          valueProblem: tierValueProblem(entry.gate),
          defines: [],
        })),
    ]),
  );

/** The tiers a scale known violation logs a ceiling for: those of JOB_TIERS above S, which is what each is compared with. */
const CEILING_TIERS = [...new Set(Object.values(JOB_TIERS).flat())].filter((tier) => tier !== "S");
/** A key of an entry's `at`: a tier of the scale bench, or a size (a count of Sessions) of the read budgets. */
const TIER_KEYS = (/** @type {string} */ key) => CEILING_TIERS.includes(key) || /^[1-9]\d*$/.test(key);

/**
 * R3 for a known-violations file (scale-known-violations.json, read-budget-known-growth.json) at file level: a table of
 * cases, each a list of entries { gate, excuse: [ events ], at: { <tier>: [ events ] } }. An entry is a sequence like
 * the rest: `excuse` holds its phase and `onlyAt` as events whose `issue` and `reason` say why the gate is excused (a new
 * exemption from its gate says why), so changing any of them is an event the history keeps.
 *
 * - An entry listed twice under one case and gate: every reader takes one of the two (red team round 3, H1).
 * - An entry whose `excuse` has no phase (B reads none: `definedProblems`; a phase beyond LAST_PHASE is no valid value):
 *   it would never end (red team ledger3, I-L2).
 * - An `onlyAt` that names no tier of the entry's `at` (round 5, L3).
 * - A key of `at` that is no tier of JOB_TIERS above S and no size: two keys could name one sequence (RT3-L3).
 * - Every log a non-empty list of distinct events, and B defined for every one, the tier logs included (`definedProblems`).
 *   The events' values are judged where the history says which are new
 *   (`ceilingEventProblems`): a measure its gate does not compare (CEILING_MEASURES), a value that is not a count
 *   (round 4, H1, L6).
 * @param {unknown} file
 * @returns {string[]}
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
      const { onlyAt } = scopeOf(entry);
      if (onlyAt !== undefined && !(isObject(entry.at) && Object.hasOwn(entry.at, onlyAt)))
        problems.push(`${where}: onlyAt ${JSON.stringify(onlyAt)} must name a tier of its at`);
      if (entry.at !== undefined && !isObject(entry.at)) problems.push(`${where}: at must be { <tier>: [ events ] }`);
      for (const [tier, log] of Object.entries(isObject(entry.at) ? entry.at : {})) {
        if (!TIER_KEYS(tier))
          problems.push(
            `${where}: ${JSON.stringify(tier)} is not a tier of its at (${CEILING_TIERS.join(", ")}, or a size)`,
          );
        problems.push(...logShapeProblems(`${where} at ${tier}`, log));
      }
    }
  }
  problems.push(...definedProblems(ceilingLogs)(file));
  return problems;
}

/**
 * R3 for the events of a known-violations file that `isOld(sequence, event)` says no ancestor holds: each must be valid.
 * @param {unknown} file
 * @param {(sequence: string, event: unknown) => boolean} isOld
 * @returns {string[]}
 */
const ceilingEventProblems = (file, isOld) =>
  ceilingLogs(file).flatMap(({ name, log, valueProblem: value }) =>
    eventsProblems(name, log, value, (event) => !isOld(name, event)),
  );

/**
 * The sequences of a file, by name: a work baseline's table, or a known-violations file's excuses and tiers.
 * @param {(file: unknown) => SequenceLog[]} logs
 */
const sequencesOf = (logs) => (/** @type {unknown} */ file) => new Map(logs(file).map(({ name, log }) => [name, log]));

/**
 * valid(s, e) for the sequences of a file: `(name, event) => boolean`, the predicate R3 judges a new event by.
 * @param {(file: unknown) => SequenceLog[]} logs
 */
const validityOf = (logs) => (/** @type {unknown} */ file) => {
  const problems = new Map(logs(file).map(({ name, valueProblem: problem }) => [name, problem]));
  return (/** @type {string} */ name, /** @type {unknown} */ event) => isValid(event, problems.get(name));
};

/**
 * The format before the ledger (#659, the ledger card): a baseline of `cases` with `raised` and `lowered` records, and
 * known violations whose tiers hold plain values. A record is read as the event it became: the measure it reached, the
 * issue and the reason. An ancestor version in that format that the migration did not cover (a branch that forked
 * before it) is judged by whether the head still holds every record's reason (`legacyProblems`).
 * @param {unknown} file
 */
const legacyBaseline = (file) => isObject(file) && isObject(file.cases);
/** @param {unknown} file */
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
/**
 * @param {string} sequence
 * @param {unknown} list
 * @param {string} [tier]
 * @returns {LegacyRecord[]}
 */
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
/**
 * @param {unknown} file
 * @returns {LegacyRecord[]}
 */
const legacyBaselineRecords = (file) => [
  ...Object.entries(isObject(file) && isObject(file.cases) ? file.cases : {}).flatMap(([name, entry]) => [
    ...recordsOf(name, entry?.raised),
    ...recordsOf(name, entry?.lowered),
  ]),
  ...(isObject(file) && Array.isArray(file.retired) ? file.retired : [])
    .filter(isObject)
    .map((entry) => ({ sequence: entry.name, retired: true, issue: entry.issue, reason: entry.reason })),
];
/**
 * @param {unknown} file
 * @returns {LegacyRecord[]}
 */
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
 * tombstone with them). Only a valid event holds a record, by the one predicate `valid(sequence, event)` that R3, B and
 * R2b ask: an invalid event sets no value, so it cannot keep a record's value either. O(records) with one pass over the
 * head's events.
 * @param {LegacyRecord[]} records
 * @param {Sequences} head
 * @param {Valid} valid
 * @returns {string[]}
 */
export function legacyProblems(records, head, valid) {
  if (typeof valid !== "function")
    throw new TypeError("legacyProblems needs valid(sequence, event): the one predicate");
  const held = new Set();
  for (const [name, log] of head)
    for (const event of log)
      if (!valid(name, event)) continue;
      else if (isTombstone(event)) held.add(JSON.stringify([name, null, null, event.issue, event.reason]));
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
 * The record files, with how each reads: its table of sequences, `valid(file)` (valid(s, e) of that file's sequences), its R3 at file level (`problems`) and for the events no
 * ancestor holds (`newEventProblems(file, isOld)`), and the format before the ledger.
 */
export const LEDGER_FILES = /** @type {LedgerFile[]} */ ([
  {
    path: "packages/storage/bench/work-baseline.json",
    sequences: sequencesOf(baselineLogs),
    valid: validityOf(baselineLogs),
    problems: baselineProblems,
    newEventProblems: baselineEventProblems,
    isLegacy: legacyBaseline,
    legacyRecords: legacyBaselineRecords,
  },
  {
    path: "packages/storage/bench/scale-known-violations.json",
    sequences: sequencesOf(ceilingLogs),
    valid: validityOf(ceilingLogs),
    problems: ceilingProblems,
    newEventProblems: ceilingEventProblems,
    isLegacy: legacyCeilings,
    legacyRecords: legacyCeilingRecords,
  },
  {
    path: "packages/storage/bench/read-budget-known-growth.json",
    sequences: sequencesOf(ceilingLogs),
    valid: validityOf(ceilingLogs),
    problems: ceilingProblems,
    newEventProblems: ceilingEventProblems,
    isLegacy: legacyCeilings,
    legacyRecords: legacyCeilingRecords,
  },
]);

/**
 * Parses a known-violations file, refusing one with problems (R3); the entries that left are in it, `liveViolations` drops them.
 * @param {string} text
 * @param {string} [label]
 * @returns {KnownViolations}
 */
export function readKnownViolations(text, label = "scale-known-violations.json") {
  const knownViolations = JSON.parse(text);
  const problems = ceilingProblems(knownViolations);
  if (problems.length > 0) throw new Error(`${label}: ${problems.join("; ")}`);
  return knownViolations;
}

/**
 * Parses the work baseline, refusing one with problems (R3).
 * @param {string} text
 * @param {string} [label]
 * @returns {Ledger}
 */
export function readLedger(text, label = "work-baseline.json") {
  const ledger = JSON.parse(text);
  const problems = baselineProblems(ledger);
  if (problems.length > 0) throw new Error(`${label}: ${problems.join("; ")}`);
  return ledger;
}
