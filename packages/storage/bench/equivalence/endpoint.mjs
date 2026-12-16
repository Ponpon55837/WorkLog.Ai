/**
 * The cold-read work mode of the equivalence harness: the vector one case costs a build on its first read in a new
 * process, and the rule that says when two builds' vectors may be compared (docs/testing.md, "端點證明").
 *
 * comparable ⇔ same contract facts ∧ no uncounted work on either side ∧ W¹ = W² on each side, with a band of 0.
 */

/** The components of one vector. `sortedRows` is a plan estimate, so it is a component of its own and never part of `rows`. */
export const COMPONENTS = [
  "executions",
  "rows",
  "sortedRows",
  "aggregatedRows",
  "bytes",
  "vmSteps",
  "changes",
  "appliesToUnits",
  "ftsSegments",
];

export const STATES = ["compared", "no_equivalent", "excluded", "pending"];

/** The closed set of reasons a cell is not compared; a cause outside it is a harness error. */
export const REASONS = [
  "none",
  "contract_differs",
  "anchor_lacks_method",
  "stress_fixture",
  "no_data",
  "uncounted",
  "unstable",
  "error",
  "result",
  "empty",
  "write_path",
  "missing",
];

export const DIRECTIONS = ["none", "same", "down", "up", "mixed"];
export const UP_REASONS = ["none", "returns_more", "unexplained"];

/** Read-paths fixtures that only the ledger guards; the ruling gives them no endpoint number this round. */
export const EXCLUDED_STRESS = [
  "appliesTo with hundreds of star globs",
  "Knowledge graph at 30,000 records",
  "every other read-paths pressure fixture",
];

/**
 * @typedef {Partial<Record<(typeof COMPONENTS)[number], number>>} Vector
 * @typedef {{ input: string, first: string, methods: Record<string, string[]>, honored: boolean, complete: boolean }} Contract
 * @typedef {{ executions: number, rows: number, sortedRows: number, aggregatedRows: number, bytes: number, vmSteps?: number, changes: number }} Counts
 * @typedef {Counts & { writers: unknown[] }} Totals what the process-wide read probe counted
 * @typedef {object} Run what one child process reported for one case
 * @property {boolean} [skipped] the selector found nothing
 * @property {{ name: string, message: string }} [error]
 * @property {string[]} [absent] store properties the case read that the build does not have
 * @property {string[]} [uncounted]
 * @property {Vector} [vector]
 * @property {Contract} [contract]
 * @property {number} [wallMs]
 * @property {{ ids: string[] }} [projection]
 * @property {{ ids: string[] }} [truth]
 * @property {Record<string, number>} [totals]
 */

/**
 * The vector of one measured window. `rows` leaves out `sortedRows`, which the probe adds to it.
 * @param {Counts} totals
 * @param {number} appliesToUnits
 * @param {number | undefined} ftsSegments
 * @returns {Vector}
 */
export function vectorOf(totals, appliesToUnits, ftsSegments) {
  return {
    executions: totals.executions,
    rows: totals.rows - totals.sortedRows,
    sortedRows: totals.sortedRows,
    aggregatedRows: totals.aggregatedRows,
    bytes: totals.bytes,
    ...(totals.vmSteps === undefined ? {} : { vmSteps: totals.vmSteps }),
    changes: totals.changes,
    appliesToUnits,
    ...(ftsSegments === undefined ? {} : { ftsSegments }),
  };
}

/**
 * Runs `run` under the process-wide probe and the appliesTo budget probe, and returns its vector, or the work the probe
 * could not count. The wall clock is read inside the window and is not part of the vector.
 * @template T
 * @template {{ units: number }} B the budget records the build's own appliesTo probe fills
 * @param {{ run: () => T | Promise<T>, probe: (run: () => Promise<T>) => Promise<{ value: T, totals: Totals }>, setBudgetProbe: (budgets: B[] | undefined) => void, segmentsOf: (writers: unknown[]) => number | undefined, now: () => number }} options
 * @returns {Promise<{ counted: true, value: T, vector: Vector, wallMs: number } | { counted: false, uncounted: string[] }>}
 */
export async function measureWindow({ run, probe, setBudgetProbe, segmentsOf, now }) {
  /** @type {B[]} */
  const budgets = [];
  setBudgetProbe(budgets);
  let wallMs = 0;
  try {
    const { value, totals } = await probe(async () => {
      const started = now();
      const result = await run();
      wallMs = now() - started;
      return result;
    });
    const units = budgets.reduce((sum, budget) => sum + budget.units, 0);
    return { counted: true, value, vector: vectorOf(totals, units, segmentsOf(totals.writers)), wallMs };
  } catch (error) {
    const uncounted = /** @type {{ uncounted?: unknown }} */ (error)?.uncounted;
    if (Array.isArray(uncounted)) return { counted: false, uncounted: uncounted.map(String) };
    throw error;
  } finally {
    setBudgetProbe(undefined);
  }
}

/**
 * W¹ = W²: every component present on either side is equal.
 * @param {Vector} a
 * @param {Vector} b
 */
export function sameVector(a, b) {
  return COMPONENTS.every((name) => a[name] === b[name]);
}

/**
 * Candidate minus anchor, for each component both have.
 * @param {Vector} anchor
 * @param {Vector} candidate
 * @returns {Vector}
 */
export function deltaOf(anchor, candidate) {
  /** @type {Vector} */
  const delta = {};
  for (const name of COMPONENTS) {
    const a = anchor[name];
    const h = candidate[name];
    if (a !== undefined && h !== undefined) delta[name] = h - a;
  }
  return delta;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null;
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isNumber(value) {
  return typeof value === "number";
}

/**
 * @param {unknown} result
 * @returns {boolean} whether the result says nothing is left to read
 */
function isFinal(result) {
  if (typeof result !== "object" || result === null) return true;
  if ("completeness" in result && isRecord(result.completeness) && result.completeness.state !== undefined)
    return result.completeness.state !== "partial";
  if ("pageInfo" in result && isRecord(result.pageInfo)) return !result.pageInfo.hasNext;
  return !("nextCursor" in result && result.nextCursor);
}

/**
 * The largest list a call returned, the size of its page.
 * @param {unknown} result
 */
function pageLength(result) {
  if (Array.isArray(result)) return result.length;
  if (typeof result !== "object" || result === null) return 0;
  return Math.max(0, ...Object.values(result).map((value) => (Array.isArray(value) ? value.length : 0)));
}

/**
 * @param {unknown[]} args
 * @returns {{ model: "page" | "cursor" | "once", requested: number | undefined }}
 */
function shapeOf(args) {
  const objects = args.filter((arg) => typeof arg === "object" && arg !== null);
  const requested = objects.flatMap((arg) => [Reflect.get(arg, "limit"), Reflect.get(arg, "pageSize")]).find(isNumber);
  const model = objects.some((arg) => Object.hasOwn(arg, "cursor"))
    ? "cursor"
    : objects.some((arg) => isNumber(Reflect.get(arg, "page")))
      ? "page"
      : "once";
  return { model, requested };
}

/**
 * Wraps a store so every method call is recorded: which method, how it pages, what size it asked for and what it got.
 * The methods run on the store itself, so private fields keep working.
 * @template {object} S
 * @param {S} store
 */
export function recordCalls(store) {
  /** @type {Array<{ method: string, model: string, requested: number | undefined, length: number, final: boolean }>} */
  const trace = [];
  /** @type {Set<string>} */
  const absent = new Set();
  const record = (/** @type {string} */ method, /** @type {unknown[]} */ args, /** @type {unknown} */ result) => {
    trace.push({ method, ...shapeOf(args), length: pageLength(result), final: isFinal(result) });
    return result;
  };
  const proxy = new Proxy(/** @type {S & object} */ (store), {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") {
        if (value === undefined && typeof property === "string") absent.add(property);
        return value;
      }
      return (/** @type {unknown[]} */ ...args) => {
        const result = value.apply(target, args);
        const method = String(property);
        return result instanceof Promise
          ? result.then((done) => record(method, args, done))
          : record(method, args, result);
      };
    },
  });
  return { store: proxy, trace, absent };
}

/**
 * The facts that say two builds were asked the same question: the logical input, the first call, how each shared method
 * pages, whether every call honoured the size it asked for, and whether the read ended because nothing was left.
 * @param {{ trace: ReturnType<typeof recordCalls>["trace"], input: string }} options
 * @returns {Contract}
 */
export function contractOf({ trace, input }) {
  /** @type {Record<string, string[]>} */
  const methods = {};
  /** @type {Map<string, boolean>} */
  const last = new Map();
  for (const call of trace) {
    const signature = `${call.model}|${call.requested ?? ""}`;
    const list = (methods[call.method] ??= []);
    if (!list.includes(signature)) list.push(signature);
    last.set(call.method, call.final);
  }
  const [first] = trace;
  return {
    input,
    first: first ? `${first.method}|${first.model}|${first.requested ?? ""}` : "",
    methods,
    honored: trace.every((call) => call.requested === undefined || call.length <= call.requested),
    complete: [...last.values()].every(Boolean),
  };
}

/**
 * @param {Contract} a
 * @param {Contract} b
 */
export function sameContract(a, b) {
  const shared = Object.keys(a.methods).filter((name) => Object.hasOwn(b.methods, name));
  return (
    a.input === b.input &&
    a.first === b.first &&
    a.honored === b.honored &&
    a.complete === b.complete &&
    shared.every((name) => a.methods[name].join(",") === b.methods[name].join(","))
  );
}

/**
 * The reason an Up is not a regression: the candidate returned rows the anchor dropped, and each Up component is at most
 * the candidate's cost per returned row times the rows dropped (Δ ≤ work_h / |ids_h| × old_dropped).
 * @param {{ delta: Vector, candidate: Vector, candidateIds: number, oldDropped: number }} input
 * @returns {"none" | "returns_more" | "unexplained"}
 */
export function upReasonOf({ delta, candidate, candidateIds, oldDropped }) {
  const up = COMPONENTS.filter((name) => (delta[name] ?? 0) > 0);
  if (up.length === 0) return "none";
  if (oldDropped <= 0 || candidateIds <= 0) return "unexplained";
  const bounded = up.every(
    (name) => /** @type {number} */ (delta[name]) <= ((candidate[name] ?? 0) / candidateIds) * oldDropped,
  );
  return bounded ? "returns_more" : "unexplained";
}

/**
 * @typedef {object} Cell
 * @property {"compared" | "no_equivalent" | "excluded" | "pending"} state
 * @property {string} reason
 * @property {boolean} red a harness error or a result the candidate must not give, not a missing piece of evidence
 * @property {"same" | "down" | "up" | "mixed"} [direction]
 * @property {Vector} [delta]
 * @property {Vector} [anchor]
 * @property {Vector} [candidate]
 * @property {string} [upReason]
 * @property {{ anchor: number, candidate: number }} [wallMs]
 * @property {Record<string, number>} [counts]
 */

/** @returns {Cell} */
const cell = (/** @type {Cell["state"]} */ state, /** @type {string} */ reason, red = false) => ({
  state,
  reason,
  red,
});

/**
 * Decides one case on one tier from the two runs of each build. A cell is exactly one of compared, no_equivalent,
 * excluded or pending, and a missing run is never a quiet pass.
 * @param {{ anchor: Array<Run | undefined>, candidate: Array<Run | undefined>, classifyPair: (anchor: Run, candidate: Run) => { counts: Record<string, number>, forbidden: number }, threw?: boolean }} input
 * @returns {Cell}
 */
export function judgeCell({ anchor, candidate, classifyPair }) {
  const runs = [...anchor, ...candidate];
  if (anchor.length !== 2 || candidate.length !== 2 || runs.some((run) => run === undefined))
    return cell("pending", "missing", true);
  const [a1, a2] = /** @type {Run[]} */ (anchor);
  const [h1, h2] = /** @type {Run[]} */ (candidate);
  const all = [a1, a2, h1, h2];
  const failed = all.find((run) => run.error);
  if (failed) {
    const lacks = a1.error?.name === "TypeError" && (a1.absent ?? []).length > 0 && h1.error === undefined;
    return lacks ? cell("no_equivalent", "anchor_lacks_method") : cell("pending", "error", true);
  }
  if (all.some((run) => run.skipped)) return cell("pending", "no_data");
  if (!a1.contract || !h1.contract) return cell("pending", "error", true);
  if (!sameContract(a1.contract, h1.contract)) return cell("no_equivalent", "contract_differs");
  if (all.some((run) => (run.uncounted ?? []).length > 0 || !run.vector)) return cell("pending", "uncounted");
  const unstable = [
    [a1, a2],
    [h1, h2],
  ].map(([x, y]) => !sameVector(/** @type {Vector} */ (x.vector), /** @type {Vector} */ (y.vector)));
  if (unstable[0] || unstable[1]) return cell("pending", "unstable", unstable[1]);
  if (!a1.projection || !h1.projection) return cell("pending", "error", true);
  const { counts, forbidden } = classifyPair(a1, h1);
  if (forbidden > 0) return { ...cell("pending", "result", true), counts };
  if (a1.projection.ids.length === 0 && h1.projection.ids.length === 0) return { ...cell("pending", "empty"), counts };
  const anchorVector = /** @type {Vector} */ (a1.vector);
  const candidateVector = /** @type {Vector} */ (h1.vector);
  const delta = deltaOf(anchorVector, candidateVector);
  const values = /** @type {number[]} */ (Object.values(delta));
  const down = values.some((value) => value < 0);
  const up = values.some((value) => value > 0);
  return {
    ...cell("compared", "none"),
    direction: down && up ? "mixed" : down ? "down" : up ? "up" : "same",
    delta,
    anchor: anchorVector,
    candidate: candidateVector,
    upReason: upReasonOf({
      delta,
      candidate: candidateVector,
      candidateIds: h1.projection.ids.length,
      oldDropped: counts.old_dropped ?? 0,
    }),
    wallMs: {
      anchor: Math.min(a1.wallMs ?? 0, a2.wallMs ?? 0),
      candidate: Math.min(h1.wallMs ?? 0, h2.wallMs ?? 0),
    },
    counts,
  };
}

/**
 * Every case on every tier gets exactly one cell. A case with no cell was not run, which is red.
 * @param {{ cases: string[], tiers: string[], cells: Map<string, Cell> }} input keys are `${tier}|${case}`
 * @returns {{ rows: Array<{ name: string, tier: string, cell: Cell }>, red: number, tally: Record<string, number> }}
 */
export function gridOf({ cases, tiers, cells }) {
  const rows = tiers.flatMap((tier) =>
    cases.map((name) => ({ name, tier, cell: cells.get(`${tier}|${name}`) ?? cell("pending", "missing", true) })),
  );
  /** @type {Record<string, number>} */
  const tally = Object.fromEntries(STATES.map((state) => [state, 0]));
  for (const row of rows) tally[row.cell.state] += 1;
  return { rows, red: rows.filter((row) => row.cell.red).length, tally };
}

/**
 * A Down counts only when at least two tiers show it delivered: the case has an independent truth, the candidate
 * returned rows, and the result is not forbidden.
 * @param {{ rows: Array<{ name: string, tier: string, cell: Cell }>, truthDefined: (name: string) => boolean }} input
 * @returns {string[]} the cases with a Down that no two tiers prove
 */
export function unprovenDowns({ rows, truthDefined }) {
  const names = new Set(
    rows.filter((row) => ["down", "mixed"].includes(row.cell.direction ?? "")).map((row) => row.name),
  );
  return [...names].filter((name) => {
    if (!truthDefined(name)) return true;
    const proving = rows.filter(
      (row) => row.name === name && row.cell.state === "compared" && (row.cell.counts?.new_dropped ?? 0) === 0,
    );
    return proving.length < 2;
  });
}
