// The work mode of read-paths.bench.mjs (`--work`): each case's SQL work, compared with the committed baseline
// (bench/work-baseline.json) or written to it. docs/testing.md, "讀取工作量".
import console from "node:console";
import crypto from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import {
  BASELINE_MEASURES,
  FIXTURE,
  compareToLedger,
  engineProblem,
  LEDGER_FILES,
  fold,
  readLedger,
  repositoryTolerance,
  toleranceBand,
  setOwn,
  updateLedger,
} from "./work-gates.mjs";
import { ledgerConflicts } from "./ledger-history.mjs";
import { resultHash } from "./work-result.mjs";

/**
 * @typedef {import("./work-gates.mjs").Ledger} Ledger
 * @typedef {import("./work-gates.mjs").WorkValues} WorkValues
 * @typedef {import("./work-gates.mjs").WorkClock} WorkClock
 * @typedef {import("./work-gates.mjs").Fixture} Fixture
 * @typedef {import("./work-gates.mjs").Tolerance} Tolerance
 * @typedef {{ executions: number, rows: number, bytes: number, vmSteps?: number, lockExecutions?: number, lockVmSteps?: number, beyond?: number }} IdentityWork the work of the statement that reads a connection's identity; `beyond`, where `connectionMark` was given: its executions beyond one on each newly opened connection
 * @typedef {WorkValues & { result: string, identity?: IdentityWork, connections?: number }} CaseWork one case's measured work, with the hash of what it returned, where `identitySql` was given and the run executed it, the work of that statement (already inside the values), and, where `connectionMark` was given, the number of connections the run used that were opened after the mark
 * @typedef {{
 *   run: () => unknown,
 *   before?: () => void,
 *   probe: (run: () => unknown) => Promise<{ value: unknown, totals: { executions: number, rows: number, bytes: number, vmSteps?: number, writeLock?: { transactions: number, executions: number, vmSteps?: number }, changes: number, writers: any[], used: object[], forSql(sql: string): (IdentityWork & { on: Map<object, number> }) | undefined } }>,
 *   setAppliesToBudgetProbe(budgets: Array<{ units: number }> | undefined): void,
 *   clearAppliesToCaches: () => void,
 *   advance: () => void,
 *   placeholders?: Array<[string, string]>,
 *   identitySql?: string,
 *   connectionMark?: () => (db: any) => boolean,
 * }} CaseWorkOptions the store's `setAppliesToBudgetProbe` takes its own budget type, which has `units` (method syntax keeps it assignable)
 */

/**
 * Replaces node:crypto's randomUUID with a seeded generator for the whole process. Every module of the store imports
 * it by name, and those bindings follow syncBuiltinESMExports, so ids keep their random order (and the B-trees their
 * shape) but are the same on every run. Returns a function that puts the real generator back.
 * @param {number} [seed]
 * @returns {() => void}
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
 * Starts the process clock at a fixed instant that then advances, so reads relative to "now" (windows, staleness, the
 * fixture's own `new Date()`) see the same dates on every day the check runs. A run takes minutes; starting at noon
 * keeps every day boundary out of reach. SQL never reads the clock (no 'now' in storage). It replaces the global
 * `Date`, so it also holds for a build that reads the clock itself (the equivalence base). The returned function shifts
 * the pinned clock, for a read that must happen days later on the same timeline.
 *
 * It advances with real elapsed time, or, with `logical`, by one millisecond per read of the clock. The first keeps the
 * order of events and their spacing close to a real run, but the milliseconds of every record it stamps differ between
 * two runs, and a hash of such a record (an Agent review's `sourceRevision` hashes `updated_at`) differs with them.
 * The second makes a timestamp a function of how many times the code read the clock, so the same code on the same seed
 * writes the same timestamps; the work bench's `result` and `(fixture)` hashes need that. `within(slots, run)` charges
 * `run` exactly `slots` reads of the logical clock, whatever it reads: its read i sees slot min(i, slots - 1), and the
 * read after it sees slot `slots`. So what follows starts at the same instant, and later than anything `run` stamped.
 * @param {string} [startIso]
 * @param {{ logical?: boolean }} [options]
 * @returns {((ms: number) => void) & { within: <T>(slots: number, run: () => T) => T }}
 */
export function pinClock(startIso = FIXTURE_NOW, { logical = false } = {}) {
  const RealDate = Date;
  const start = RealDate.parse(startIso);
  const origin = performance.now();
  let shiftMs = 0;
  let reads = 0;
  let lastSlot = Infinity;
  const now = () => start + shiftMs + (logical ? Math.min(reads++, lastSlot) : Math.floor(performance.now() - origin));
  class PinnedDate extends RealDate {
    constructor(/** @type {[] | ConstructorParameters<DateConstructor>} */ ...args) {
      if (args.length === 0) super(now());
      else super(...args);
    }
    static now() {
      return now();
    }
  }
  Object.defineProperty(globalThis, "Date", { value: PinnedDate, configurable: true, writable: true });
  /** Moves the pinned clock to `ms` after the instant it would read now; 0 moves it back. */
  const shift = (/** @type {number} */ ms) => {
    shiftMs = ms;
  };
  return Object.assign(shift, {
    within: (/** @type {number} */ slots, /** @type {() => any} */ run) => {
      const first = reads;
      lastSlot = first + slots - 1;
      try {
        return run();
      } finally {
        lastSlot = Infinity;
        reads = first + slots;
      }
    },
  });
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
 * @param {string} prefix
 * @param {number} [length]
 * @returns {{ directory: string, root: string }}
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
 * undefined when none of them has one. A connection the case closed is skipped. The `(tolerance)` sequence says why it is a
 * measure.
 * @param {Iterable<any>} writers
 * @returns {number | undefined}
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
 * Whether a thrown value is a probe's refusal: an object with the list `uncounted` of the work it would not count.
 * @param {unknown} error
 * @returns {error is { uncounted: string[] }}
 */
function isUncounted(error) {
  return typeof error === "object" && error !== null && "uncounted" in error && Array.isArray(error.uncounted);
}

/**
 * The work of every case, each run in order under `measure`. Every case runs whatever `only` selects; `only` picks which
 * measurements are returned. A case's work depends on what the cases before it wrote (four finalize cases add Sessions
 * that later reads see), so a `--case` run measures exactly what the full run does by running the same sequence (red
 * team M3: `--case` measured rows 2,572 where the full run measured 2,580). Work a probe refused is collected for every
 * case, keyed like the measurement.
 * @template Run
 * @param {{ cases: Record<string, Run>, only?: string, measure: (name: string, run: Run) => Promise<WorkValues> }} options
 * @returns {Promise<{ measured: Record<string, WorkValues>, uncounted: string[] }>}
 */
export async function measureWork({ cases, only, measure }) {
  /** @type {Record<string, WorkValues>} */
  const measured = {};
  /** @type {string[]} */
  const uncounted = [];
  for (const [name, run] of Object.entries(cases)) {
    try {
      const values = await measure(name, run);
      if (only === undefined || name === only) setOwn(measured, name, values);
    } catch (error) {
      if (!isUncounted(error)) throw error;
      uncounted.push(...error.uncounted.map((item) => `${name}: ${item}`));
    }
  }
  return { measured, uncounted };
}

/**
 * Advances `data_revision` of the database at `file` by one, the statement the triggers of a write run. Every cache
 * whose answer depends on the data is keyed by that counter (`DataRevisionCache`), so one step empties them all without
 * naming any: a cache added later is covered, and one that is not keyed by it is found by `--verify-cold`. A new
 * connection writes it, so a store's own connection, read-only or not, sees the new revision. A file without
 * `change_revisions` is left alone.
 * @param {string} file
 * @returns {void}
 */
export function advanceDataRevision(file) {
  const db = new DatabaseSync(file);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'change_revisions'").get()) return;
    db.prepare("UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1").run();
  } finally {
    db.close();
  }
}

/**
 * One case's work, measured cold: advance, warm once, advance again, then measure one run under the process-wide probe
 * and the appliesTo budget probe. A read answered from a cache keyed by the data (`DataRevisionCache`) costs a fraction
 * of its first read (`searchKnowledge`'s staleness 8 rows against 5,014); the second advance makes every such read the
 * first one, so the value is the work of the read, not of the cache's state. The first makes the warm run compute too:
 * without it a case that repeats the previous case's call is answered from that case's cache, the compile caches stay
 * empty, and the measured run pays their misses (the value followed the case before it). The value is cold by the
 * product's own key, and `--verify-cold` checks it against a service instance made new.
 *
 * `advance` moves `data_revision` of every database the cases read. `result` is the hash of what the measured run
 * returned (work-result.mjs), so an answer that changed is told from the same answer found with less work;
 * `placeholders` are the random paths the hash must not see.
 *
 * The warm run starts from empty appliesTo compile caches. They hold no data: a glob compiles to the same function
 * whatever the rows are, so no revision empties them, and they are bounded and process-wide with misses charged. The
 * 600-glob attention case holds more globs than they keep, so without the reset its units followed whatever ran earlier
 * in the process (one extra miss, +272, on CI run 47512262874 attempt 2). `renew` (only `measureColdPair` passes it)
 * replaces the service instance after the second advance.
 * @param {CaseWorkOptions} options
 * @param {() => void} [renew]
 * @returns {Promise<CaseWork>}
 */
export async function measureCaseWork(options, renew) {
  const { run, before, clearAppliesToCaches, advance } = options;
  before?.();
  clearAppliesToCaches();
  advance();
  await run();
  advance();
  // Taken before the instance is replaced: a connection the run uses and that was opened after this point is new.
  const opened = options.connectionMark?.();
  renew?.();
  before?.();
  return measureProbed(options, opened);
}

/**
 * `--verify-cold`: the equality that makes the value above a cold value. `advanced` is `measureCaseWork`'s; `renewed` is
 * the same steps with the service instance replaced after the advance, so the data, the revision and what the database
 * itself keeps by revision are the same, and only what the old instance remembered is gone. A cache whose answer follows
 * the data is keyed by the data revision, and the advance emptied it: equal means no such cache of the instance
 * outlives the advance; one that is not keyed by it shows as `advanced` below `renewed`. What does not follow the data
 * is a constant of the connection (the identity a cursor binds, `readConnectionDatabaseId`): the instance keeps it
 * across the advance and the new one reads it once, a cost of the connection, not of the data. Pass `identitySql` and
 * each side reports that statement's work apart (`CaseWork.identity`), for `coldDifferences` to take out of both.
 * @param {CaseWorkOptions & { renew: () => void }} options
 * @returns {Promise<{ advanced: CaseWork, renewed: CaseWork }>}
 */
export async function measureColdPair(options) {
  return { advanced: await measureCaseWork(options), renewed: await measureCaseWork(options, options.renew) };
}

/**
 * What differs between the two values of `measureColdPair`, as lines: the work measures within the gate's own bands
 * (`advanced` standing for the recorded value, `renewed` for the measurement), and `result` exactly. Left out is
 * `changes`: it counts rows written on a connection, and a connection keeps scratch rows of its own (the page anchors
 * of a paged read sit in a temp table that the next read deletes and fills again, 426 rows more on a connection that
 * has read before than on one that has not), so a new connection counts fewer without any cache surviving. A cache
 * that does survive shows in the reads it saves: executions, rows, bytes, appliesTo units.
 *
 * The work of the statement that reads the connection's identity (`K`, `CaseWork.identity`) is taken out of both sides
 * first: `W_new - K_new = W_adv - K_adv`. Taking it from both keeps a data cache that saves a read and rereads the
 * identity in its place visible in the data's own work. One more rule keeps the constant a constant, the same on both
 * sides, for every case and for each connection c the run used: `K_c <= 1` when c was opened after the advance
 * (`connectionMark`, read-probe.ts), and `K_c = 0` when it was not. It is judged connection by connection: in a total, a
 * connection that reads twice hides behind one that does not read. So an advanced instance that reuses its old
 * connections reads the identity 0 times, a new one that binds cursors on two stores may read it twice, once on each, and
 * a case that opens a connection on every call (the recall evaluator) once on each of those.
 * What the judgment cannot see: a process-level cache keyed by something that is the same before and after the swap of
 * instances (the same file, the same identity). Both sides read it from the same place, so the two values are equal with
 * or without it.
 * @param {string} name
 * @param {{ advanced: CaseWork, renewed: CaseWork }} pair
 * @param {Tolerance} [tolerance]
 * @returns {string[]}
 */
export function coldDifferences(name, { advanced, renewed }, tolerance = repositoryTolerance()) {
  const lines = [];
  for (const measure of BASELINE_MEASURES.filter((measure) => measure !== "changes")) {
    const [was, now] = [withoutIdentity(advanced, measure), withoutIdentity(renewed, measure)];
    if (was === undefined && now === undefined) continue;
    if (was === undefined || now === undefined) {
      lines.push(
        `${name}: ${measure} ${was === undefined ? "measured but not in the baseline" : "in the baseline but not measured"}`,
      );
      continue;
    }
    const { low, high } = toleranceBand(measure, was, tolerance);
    if (now < low || now > high)
      lines.push(`${name}: ${measure} ${now} against the baseline ${was} (allowed ${low}..${high})`);
  }
  /** @type {Array<[string, CaseWork]>} */
  const sides = [
    ["advanced", advanced],
    ["new", renewed],
  ];
  for (const [side, work] of sides) {
    const { executions: reads = 0, beyond = 0 } = work.identity ?? {};
    if (work.connections === undefined) lines.push(`${name}: the ${side} instance's new connections were not counted`);
    else if (beyond > 0)
      lines.push(
        `${name}: the ${side} instance read its connection's identity ${reads} time(s), ${beyond} more than once on each of ${work.connections} newly opened connection(s); a connection reads it at most once, when it is new`,
      );
  }
  if (advanced.result !== renewed.result) lines.push(`${name}: result ${advanced.result} against ${renewed.result}`);
  return lines;
}

/**
 * One measure of `work` without the identity statement's share of it.
 * @param {CaseWork} work
 * @param {string} measure
 * @returns {number | undefined}
 */
function withoutIdentity(work, measure) {
  const value = /** @type {number | undefined} */ (
    /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (work))[measure]
  );
  const share = /** @type {Record<string, number | undefined> | undefined} */ (work.identity)?.[measure];
  return value === undefined || share === undefined ? value : value - share;
}

/**
 * The executions beyond one on each connection that `opened` says is new, and beyond none on each other one.
 * @param {Map<object, number>} on
 * @param {(db: any) => boolean} opened
 * @returns {number}
 */
function readsBeyondOnce(on, opened) {
  return [...on].reduce((sum, [db, reads]) => sum + Math.max(0, reads - (opened(db) ? 1 : 0)), 0);
}

/**
 * @param {CaseWorkOptions} options
 * @param {((db: any) => boolean) | undefined} opened whether a connection was opened after the mark
 * @returns {Promise<CaseWork>}
 */
async function measureProbed({ run, probe, setAppliesToBudgetProbe, placeholders = [], identitySql }, opened) {
  /** @type {Array<{ units: number }>} */
  const budgets = [];
  setAppliesToBudgetProbe(budgets);
  try {
    const { totals, value } = await probe(run);
    const segments = ftsSegments(totals.writers);
    const identity = identitySql === undefined ? undefined : totals.forSql(identitySql);
    return {
      ...(identity === undefined
        ? {}
        : {
            identity: {
              executions: identity.executions,
              rows: identity.rows,
              bytes: identity.bytes,
              ...(identity.vmSteps === undefined ? {} : { vmSteps: identity.vmSteps }),
              ...(identity.lockExecutions === undefined ? {} : { lockExecutions: identity.lockExecutions }),
              ...(identity.lockVmSteps === undefined ? {} : { lockVmSteps: identity.lockVmSteps }),
              ...(opened === undefined ? {} : { beyond: readsBeyondOnce(identity.on, opened) }),
            },
          }),
      ...(opened === undefined ? {} : { connections: totals.used.filter(opened).length }),
      executions: totals.executions,
      rows: totals.rows,
      bytes: totals.bytes,
      ...(totals.vmSteps === undefined ? {} : { vmSteps: totals.vmSteps }),
      changes: totals.changes,
      appliesToUnits: budgets.reduce((sum, budget) => sum + budget.units, 0),
      ...(segments === undefined ? {} : { ftsSegments: segments }),
      // A case that opened no write transaction records none of the three, as one without an FTS index records none.
      ...(totals.writeLock === undefined
        ? {}
        : {
            lockTransactions: totals.writeLock.transactions,
            lockExecutions: totals.writeLock.executions,
            ...(totals.writeLock.vmSteps === undefined ? {} : { lockVmSteps: totals.writeLock.vmSteps }),
          }),
      result: resultHash(value, placeholders),
    };
  } finally {
    setAppliesToBudgetProbe(undefined);
  }
}

/**
 * Parses the work baseline, refusing one with problems (lib/work-gates.mjs, R3; the history check judges the head the same way).
 * @param {string} path
 * @returns {Ledger}
 */
export function readBaseline(path) {
  return readLedger(readFileSync(path, "utf8"), path);
}

/**
 * The Node and SQLite this process runs, the pair VM steps follow.
 * @returns {import("./work-gates.mjs").Engine}
 */
export function engine() {
  return { node: process.version, sqlite: process.versions.sqlite };
}

/**
 * `--check`: the run must use the Node the ledger was measured with (VM steps follow the bundled SQLite, so another
 * version would fail or pass for the wrong reason), the seeded data must be the recorded data, and every case must
 * stay inside its band (R1, both directions, `result` exactly). `only` is the one case a `--case` run measures.
 * Returns the failures.
 * @param {Ledger} ledger
 * @param {Record<string, WorkValues>} measured
 * @param {{ clock: WorkClock, fixture?: Fixture, only?: string }} options
 * @returns {string[]}
 */
export function checkAgainstLedger(ledger, measured, { clock, fixture, only }) {
  const failures = [];
  const problem = engineProblem(ledger, engine());
  if (problem) failures.push(problem);
  const recorded = fold(FIXTURE, ledger[FIXTURE]).values;
  if (fixture !== undefined && (recorded.fixture !== fixture.fixture || recorded.sessions !== fixture.sessions))
    failures.push(
      `the seeded data is ${fixture.fixture} (${fixture.sessions} Sessions), the ledger holds ${recorded.fixture} (${recorded.sessions}); append an event to ${FIXTURE} (--update-baseline --reason --issue)`,
    );
  if (Object.values(measured).some((entry) => entry.vmSteps === undefined))
    failures.push(`VM steps were not measured: Node ${process.version} has no StatementSync.stat (Node 26.8+).`);
  const { regressions, stale, missing } = compareToLedger(ledger, measured, clock, only);
  failures.push(...regressions.map((line) => `regression: ${line}`));
  failures.push(
    ...stale.map((line) => `stale record: ${line}; record it in this commit (--update-baseline) so it guards again`),
  );
  failures.push(...missing.map((line) => `missing: ${line}`));
  return failures;
}

/**
 * `--update-baseline`: the events `measured` owes `ledger` (lib/work-gates.mjs, updateLedger), from the command line
 * `args` (`--reason=`, `--issue=#n`, `--retire=<case>` any number of times) and the history of `repo`, whose R2b
 * conflicts are written again as the check judges them. Returns the refusals, and the ledger to write when there are none.
 * @param {{ args: string[], repo: string, ledger: Ledger, measured: Record<string, WorkValues>, clock: WorkClock, fixture: Fixture }} options
 * @returns {{ refusals: string[], ledger?: Ledger }}
 */
export function planLedgerUpdate({ args, repo, ledger, measured, clock, fixture }) {
  const valueOf = (/** @type {string} */ name) =>
    args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
  return updateLedger(ledger, measured, {
    reason: valueOf("reason"),
    issue: valueOf("issue"),
    retire: args.filter((argument) => argument.startsWith("--retire=")).map((argument) => argument.slice(9)),
    clock,
    engine: engine(),
    fixture,
    conflicts: ledgerConflicts(repo, LEDGER_FILES[0], ledger),
  });
}

/**
 * @param {string} path
 * @param {Ledger} ledger
 * @returns {void}
 */
export function writeLedger(path, ledger) {
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}

/**
 * One line per measured case: its values, each beside the ledger's where they differ, and the pending mark it carries.
 * @param {Record<string, WorkValues>} measured
 * @param {Ledger} [ledger]
 * @returns {string[]}
 */
export function describeWork(measured, ledger) {
  return Object.entries(measured).map(([name, values]) => {
    const { values: recorded, pending } = fold(name, ledger?.[name]);
    const cells = BASELINE_MEASURES.map((measure) =>
      values[measure] === undefined
        ? `${measure} -`
        : `${measure} ${values[measure]}${recorded[measure] !== undefined && recorded[measure] !== values[measure] ? ` (ledger ${recorded[measure]})` : ""}`,
    );
    return `${name}: ${cells.join(", ")}${pending ? ` [pending until ${pending.until}: ${pending.reason}, ${pending.issue}]` : ""}`;
  });
}

/**
 * @param {Record<string, WorkValues>} measured
 * @param {Ledger} [ledger]
 * @returns {void}
 */
export function printWork(measured, ledger) {
  for (const line of describeWork(measured, ledger)) console.log(line);
}
