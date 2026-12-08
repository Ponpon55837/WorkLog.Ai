// The work mode of read-paths.bench.mjs (`--work`): each case's SQL work, compared with the committed baseline
// (bench/work-baseline.json) or written to it. docs/testing.md, "讀取工作量".
import console from "node:console";
import crypto from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import {
  BASELINE_MEASURES,
  STAT_STATES,
  compareToBaseline,
  pendingProblem,
  recordFileProblems,
  toleranceBand,
} from "./work-gates.mjs";

/**
 * Replaces node:crypto's randomUUID with a seeded generator for the whole process. Every module of the store imports
 * it by name, and those bindings follow syncBuiltinESMExports, so ids keep their random order (and the B-trees their
 * shape) but are the same on every run. Returns a function that puts the real generator back.
 */
export function seedRandomUuids(seed = 0x5eed) {
  const original = crypto.randomUUID;
  let state = seed >>> 0;
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  crypto.randomUUID = () => {
    const bytes = Array.from({ length: 16 }, () => Math.floor(next() * 256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  syncBuiltinESMExports();
  return () => {
    crypto.randomUUID = original;
    syncBuiltinESMExports();
  };
}

/**
 * The benches' "now" on the synthetic timeline: a day and a half after the scale fixture's last Session
 * (lib/synthetic-scale.mjs ends on 2026-11-30T00:00Z), at noon.
 */
export const FIXTURE_NOW = "2026-12-01T12:00:00.000Z";

/**
 * Starts the process clock at a fixed instant that then advances with real elapsed time, so reads relative to "now"
 * (windows, staleness, the fixture's own `new Date()`) see the same dates on every day the check runs. A run takes
 * minutes; starting at noon keeps every day boundary out of reach. SQL never reads the clock (no 'now' in storage).
 * It replaces the global `Date`, so it also holds for a build that reads the clock itself (the equivalence base).
 * The returned function shifts the pinned clock, for a read that must happen days later on the same timeline.
 */
export function pinClock(startIso = FIXTURE_NOW) {
  const RealDate = Date;
  const start = RealDate.parse(startIso);
  const origin = performance.now();
  let shiftMs = 0;
  const now = () => start + shiftMs + Math.floor(performance.now() - origin);
  class PinnedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(now());
      else super(...args);
    }
    static now() {
      return now();
    }
  }
  globalThis.Date = PinnedDate;
  /** Moves the pinned clock to `ms` after the instant it would read now; 0 moves it back. */
  return (ms) => {
    shiftMs = ms;
  };
}

/** The length of the benches' fixture roots (read-paths, scale): /tmp's and macOS's temp directories fit under it. */
const FIXTURE_ROOT_LENGTH = 128;

/**
 * A fixture's project root of exactly `length` characters under a new temporary directory: `directory` (remove it when
 * done) holds `root`, a padding segment of "p" that fills it up. Every read of a project row returns its root path, and
 * appliesTo matching walks it, so a root under the platform's temp directory (/tmp on Linux, /var/folders/… on macOS,
 * a long TMPDIR) moved the measured bytes and appliesTo units with the directory's length (red team gates round 3, L4;
 * round 4, L5). So the root must come out of the store's normalization (resolve and normalize,
 * `canonicalizeProjectRoot`) unchanged, and be printable ASCII without a quote, a control character or a backslash
 * other than Windows' separator: then its length in UTF-8 bytes is its length in characters (128). Its JSON is as long
 * too, except on Windows, where each separator is escaped; the gates that compare exact values run on Linux. Anything
 * else (a temporary directory too long to leave room, or one outside that set) fails, naming the variable os.tmpdir()
 * reads (TMPDIR, or TEMP and TMP on Windows); nothing is padded silently. A bench that stores the roots checks what the
 * store kept too (scale.bench.mjs).
 */
export function fixtureRoot(prefix, length = FIXTURE_ROOT_LENGTH) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const padding = length - join(directory, "p").length + 1;
  const root = join(directory, "p".repeat(Math.max(padding, 1)));
  const plain = [...root].every((character) =>
    character === "\\" ? sep === "\\" : character >= " " && character <= "~" && character !== '"',
  );
  if (padding < 1 || resolve(root) !== root || !plain || root.length !== length) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error(
      `The temporary directory ${directory} gives no ${length}-character fixture root of plain ASCII (no quote, backslash or control character); set ${process.platform === "win32" ? "TEMP (and TMP)" : "TMPDIR"} to a shorter plain ASCII directory.`,
    );
  }
  mkdirSync(root);
  return { directory, root };
}

/**
 * The FTS5 segments of the search index (`search_fts`) in the databases `writers` holds (each file once), summed;
 * undefined when none of them has one. A connection the case closed is skipped. BASELINE_TOLERANCE says why it is a
 * measure.
 */
export function ftsSegments(writers) {
  let total;
  const files = new Set();
  for (const db of writers) {
    if (!db.isOpen) continue;
    const file = db.location() ?? db;
    if (files.has(file)) continue;
    files.add(file);
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'search_fts_idx'").get()) continue;
    total = (total ?? 0) + db.prepare("SELECT COUNT(DISTINCT segid) AS segments FROM search_fts_idx").get().segments;
  }
  return total;
}

/**
 * The work of every case in each planner-statistics state (STAT_STATES): `enterState(state)` puts every database into
 * the state, then each case runs in order under `measure`. Every case runs whatever `only` selects; `only` picks which
 * measurements are returned. A case's work depends on what the cases before it wrote (four finalize cases add Sessions
 * that `getContext` reads in the second state) and on the statistics ANALYZE took from that data, so a `--case` run
 * measures exactly what the full run does by running the same sequence (red team M3: `--case` measured rows 2,572
 * where the full run measured 2,580). Work a probe refused is collected for every case, keyed like the measurement.
 */
export async function measureWorkInStates({ cases, only, enterState, measure }) {
  const measured = {};
  const uncounted = [];
  for (const state of STAT_STATES) {
    enterState(state);
    for (const [name, run] of Object.entries(cases)) {
      const key = state === "no-stats" ? name : `${name} [analyzed]`;
      try {
        const values = await measure(name, run);
        if (only === undefined || name === only) measured[key] = values;
      } catch (error) {
        if (!Array.isArray(error?.uncounted)) throw error;
        uncounted.push(...error.uncounted.map((item) => `${key}: ${item}`));
      }
    }
  }
  return { measured, uncounted };
}

/**
 * One case's work: warm once, then one run under the process-wide probe and the appliesTo budget probe. The warm run
 * starts from empty appliesTo compile caches: they are bounded and process-wide, their misses are charged, and the
 * 600-glob attention case holds more globs than they keep, so without the reset its units followed whatever ran
 * earlier in the process (one extra miss, +272, on CI run 47512262874 attempt 2).
 */
export async function measureCaseWork({ run, before, probe, setAppliesToBudgetProbe, clearAppliesToCaches }) {
  before?.();
  clearAppliesToCaches();
  await run();
  before?.();
  const budgets = [];
  setAppliesToBudgetProbe(budgets);
  try {
    const { totals } = await probe(run);
    const segments = ftsSegments(totals.writers);
    return {
      executions: totals.executions,
      rows: totals.rows,
      bytes: totals.bytes,
      ...(totals.vmSteps === undefined ? {} : { vmSteps: totals.vmSteps }),
      changes: totals.changes,
      appliesToUnits: budgets.reduce((sum, budget) => sum + budget.units, 0),
      ...(segments === undefined ? {} : { ftsSegments: segments }),
    };
  } finally {
    setAppliesToBudgetProbe(undefined);
  }
}

/**
 * Parses the work baseline, refusing one whose values or records are not counts (lib/work-gates.mjs,
 * recordFileProblems; the history check judges the head with the same function).
 */
export function readBaseline(path) {
  const baseline = JSON.parse(readFileSync(path, "utf8"));
  const problems = recordFileProblems("baseline", baseline);
  if (problems.length > 0) throw new Error(`${path}: ${problems.join("; ")}`);
  return baseline;
}

function engine() {
  return { node: process.version, sqlite: process.versions.sqlite };
}

/**
 * `--check`: the run must use the Node the baseline was measured with (VM steps follow the bundled SQLite, so another
 * version would fail or pass for the wrong reason), and every case must stay inside its band. Returns the failures.
 */
export function checkAgainstBaseline(baseline, measured, clock) {
  const failures = [];
  const now = engine();
  if (now.node !== baseline.measuredWith.node || now.sqlite !== baseline.measuredWith.sqlite)
    failures.push(
      `The baseline was measured with Node ${baseline.measuredWith.node} (SQLite ${baseline.measuredWith.sqlite}); this run uses Node ${now.node} (SQLite ${now.sqlite}). Run the work check on that exact Node, or move the baseline with --update-baseline --reason --issue.`,
    );
  if (Object.values(measured).some((entry) => entry.vmSteps === undefined))
    failures.push(`VM steps were not measured: Node ${now.node} has no StatementSync.stat (Node 26.8+).`);
  const { regressions, stale, missing } = compareToBaseline(baseline.cases, measured, clock);
  failures.push(...regressions.map((line) => `regression: ${line}`));
  failures.push(
    ...stale.map((line) => `stale baseline: ${line}; lower it in this commit (--update-baseline) so it guards again`),
  );
  failures.push(...missing.map((line) => `missing: ${line}`));
  return failures;
}

/**
 * `--update-baseline`: moves the baseline to the measured values, only in the directions the base check accepts.
 *
 * - A value below the recorded one is written: the anchor follows every improvement.
 * - A value above the recorded one but inside its band is not written: the recorded value stays, so steps inside the
 *   band cannot add up to a drift (35 raises of 2% double a value) without a reason.
 * - A value above its band needs `reason` and `issue`, and adds `{ measure, from, to, issue, reason }` to `raised`; a
 *   raised entry stays when the measure goes back down (the history check keeps `raised` append-only).
 * - A new case needs no reason. A case marked `pending` keeps the mark, which must still hold.
 * - A recorded case this run did not measure stays as it is (a `--case` run updates one case), unless `retire` names
 *   it: then it moves to `retired` with the reason and issue, and `renamedTo` names its new case if it was renamed.
 * - Moving to another Node or SQLite also needs a reason.
 * Returns the refusals; nothing is written when there are any.
 */
export function updateBaseline(baseline, measured, { reason, issue, retire = [], renamedTo, clock }) {
  const refusals = [];
  const explained = Boolean(reason?.trim()) && /^#\d+$/.test(issue ?? "");
  const now = engine();
  const moved = baseline.measuredWith.node !== now.node || baseline.measuredWith.sqlite !== now.sqlite;
  if (moved && !explained)
    refusals.push(
      `moving the baseline from Node ${baseline.measuredWith.node} to ${now.node} needs --reason and --issue=#n`,
    );
  const retired = [...(baseline.retired ?? [])];
  for (const name of retire) {
    if (!(name in baseline.cases)) refusals.push(`--retire "${name}": not in the baseline`);
    else if (name in measured) refusals.push(`--retire "${name}": still measured`);
    else if (!explained) refusals.push(`--retire "${name}" needs --reason and --issue=#n`);
    else if (renamedTo !== undefined && !(renamedTo in measured))
      refusals.push(`--renamed-to "${renamedTo}": not measured`);
    else retired.push({ name, issue, reason: reason.trim(), ...(renamedTo === undefined ? {} : { renamedTo }) });
  }
  const cases = {};
  for (const [name, was] of Object.entries(baseline.cases))
    if (!(name in measured) && !retire.includes(name)) cases[name] = was;
  for (const [name, values] of Object.entries(measured)) {
    const renamedFrom = renamedTo === name && retire.length === 1 ? baseline.cases[retire[0]] : undefined;
    const was = baseline.cases[name] ?? renamedFrom;
    const pendingIssue = pendingProblem(name, baseline.cases[name]?.pending, clock);
    if (pendingIssue) refusals.push(pendingIssue);
    const raised = [...(baseline.cases[name]?.raised ?? [])];
    const written = {};
    for (const measure of BASELINE_MEASURES) {
      const value = values[measure];
      if (value === undefined) {
        if (was?.[measure] !== undefined) refusals.push(`${name}: ${measure} is recorded but was not measured`);
        continue;
      }
      if (was?.[measure] === undefined || value <= was[measure]) {
        written[measure] = value;
        continue;
      }
      if (value <= toleranceBand(measure, was[measure]).high) {
        written[measure] = was[measure];
        continue;
      }
      if (!explained)
        refusals.push(`${name}: ${measure} ${was[measure]} -> ${value} is a raise; pass --reason and --issue=#n`);
      else raised.push({ measure, from: was[measure], to: value, issue, reason: reason.trim() });
      written[measure] = value;
    }
    cases[name] = {
      ...(baseline.cases[name]?.pending ? { pending: baseline.cases[name].pending } : {}),
      ...written,
      ...(raised.length > 0 ? { raised } : {}),
    };
  }
  if (refusals.length > 0) return { refusals };
  const names = [
    ...Object.keys(baseline.cases).filter((name) => name in cases),
    ...Object.keys(cases).filter((name) => !(name in baseline.cases)),
  ];
  const ordered = Object.fromEntries(names.map((name) => [name, cases[name]]));
  return {
    refusals,
    baseline: { ...baseline, measuredWith: now, cases: ordered, ...(retired.length > 0 ? { retired } : {}) },
  };
}

export function writeBaseline(path, baseline) {
  writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
}

export function printWork(measured, baseline) {
  for (const [name, values] of Object.entries(measured)) {
    const was = baseline?.cases?.[name];
    const cells = BASELINE_MEASURES.map((measure) =>
      values[measure] === undefined
        ? `${measure} -`
        : `${measure} ${values[measure]}${was?.[measure] !== undefined && was[measure] !== values[measure] ? ` (baseline ${was[measure]})` : ""}`,
    );
    console.log(
      `${name}: ${cells.join(", ")}${was?.pending ? ` [pending until ${was.pending.until}: ${was.pending.reason}, ${was.pending.issue}]` : ""}`,
    );
  }
}
