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

/**
 * The components that decide a direction or an Up: each has a second source that counts it apart from the probe (the
 * independent counter of child.mjs: its own statement wrappers and `total_changes()`; it imports nothing the probe or the
 * baseline's counters are made of), and the two are equal on the cell or the cell is not evidence (`calibrationOf`). What
 * the calibration verifies is the aggregation of the probe's wrappers: `vmSteps` and `changes` read the same SQLite
 * counters on both sides, so SQLite itself is not checked. The others are listed and decide nothing: `sortedRows` is a plan
 * estimate, `aggregatedRows` is computed from the plan, `appliesToUnits` comes from the build's own budget probe, and
 * `ftsSegments` is read by one function (work-baseline.mjs, `ftsSegments`) that the probe's vector and any second count
 * would both call, so nothing counts it apart from the probe that reports it.
 */
export const DIRECTIONAL = ["executions", "rows", "bytes", "vmSteps", "changes"];

export const STATES = ["compared", "no_equivalent", "excluded", "pending"];

/** The closed set of reasons a cell is not compared; a cause outside it is a harness error. */
export const REASONS = [
  "none",
  "contract_differs",
  "anchor_lacks_method",
  "stress_fixture",
  "no_data",
  "uncounted",
  "uncalibrated",
  "unstable",
  "error",
  "result",
  "empty",
  "write_path",
  "missing",
];

export const DIRECTIONS = ["none", "same", "down", "up", "mixed"];
export const UP_REASONS = ["none", "unexplained"];

/**
 * @typedef {Partial<Record<(typeof COMPONENTS)[number], number>>} Vector
 * @typedef {{ input: string, first: string, methods: Record<string, string> }} Contract the request side only: the logical input, the first call, and how each method was first asked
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
 * @property {string[]} [leaves] the fields of the answers the window got (`recordCalls`, `leafPathsOf`)
 * @property {{ ids: string[] }} [truth]
 * @property {boolean} [open] a method's last answer still said more follows (a result, not part of the contract)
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
 * Whether an answer says more follows, at any depth: a `completeness` that is partial, a `pageInfo` that has a next
 * page, or a cursor to continue from. A walk that ends on such an answer did not read everything.
 * @param {unknown} result
 * @returns {boolean}
 */
export function saysMoreFollows(result) {
  if (Array.isArray(result)) return result.some(saysMoreFollows);
  if (!isRecord(result)) return false;
  if (isRecord(result.completeness) && result.completeness.state === "partial") return true;
  if (isRecord(result.pageInfo) && result.pageInfo.hasNext === true) return true;
  if (typeof result.nextCursor === "string" && result.nextCursor !== "") return true;
  return Object.values(result).some(saysMoreFollows);
}

/**
 * How one call asked: the page model, the size asked for, and the names of the parameters (never their values).
 * @param {unknown[]} args
 * @returns {{ model: "page" | "cursor" | "once", requested: number | undefined, keys: string }}
 */
function shapeOf(args) {
  const objects = args.filter(isRecord);
  const requested = objects.flatMap((arg) => [Reflect.get(arg, "limit"), Reflect.get(arg, "pageSize")]).find(isNumber);
  const model = objects.some((arg) => Object.hasOwn(arg, "cursor"))
    ? "cursor"
    : objects.some((arg) => isNumber(Reflect.get(arg, "page")))
      ? "page"
      : "once";
  const keys = objects
    .flatMap((arg) => Object.keys(arg))
    .sort()
    .join(",");
  return { model, requested, keys };
}

/**
 * The fields an answer has, as paths: every leaf (a scalar or null) of the value, with an array index written `[]`, so the
 * paths do not depend on how many rows came back. Only the part of the path after the last array that holds it is kept for a
 * leaf inside an array (`history[].after.id` and `history.items[].after.id` are both `after.id`, and the scalars of
 * `history[].changedFields[]` are `changedFields[]`): a list that moves under an envelope is
 * not a field the answer lost, and a leaf outside any array keeps its whole path. An empty array or object holds no leaf. A
 * field the other side lacks is found by `lacksOf`; two arrays that share a relative leaf name can hide each other's field
 * (the cost of not calling a moved list a loss). O(size of the value).
 * @param {unknown} value
 * @returns {string[]} sorted, without repeats
 */
export function leafPathsOf(value) {
  /** @type {Set<string>} */
  const found = new Set();
  /** @param {unknown} node @param {string} path */
  const walk = (node, path) => {
    if (node === undefined || typeof node === "function") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, `${path}[]`);
      return;
    }
    if (isRecord(node) && !(node instanceof Date)) {
      for (const [key, child] of Object.entries(node)) walk(child, path === "" ? key : `${path}.${key}`);
      return;
    }
    // An array of scalars ends in `[]`: the array it sits in is the last one before that.
    const own = path.endsWith("[]") ? path.slice(0, -2) : path;
    const last = own.lastIndexOf("[]");
    found.add(last < 0 ? path : `${own.slice(last + 3)}${path.slice(own.length)}`);
  };
  walk(value, "");
  return [...found].sort();
}

/**
 * The fields the anchor's answers have that the candidate's do not: A \ H over the leaves of every method's answers.
 * @param {string[]} anchor
 * @param {string[]} candidate
 * @returns {string[]}
 */
export function lacksOf(anchor, candidate) {
  const have = new Set(candidate);
  return anchor.filter((path) => !have.has(path));
}

/**
 * Wraps a store so every method call is recorded: which method, how it asked, and whether its answer says more follows.
 * The methods run on the store itself, so private fields keep working.
 * @template {object} S
 * @param {S} store
 */
export function recordCalls(store) {
  /** @type {Array<{ method: string, model: string, requested: number | undefined, keys: string, open: boolean }>} */
  const trace = [];
  /** @type {Set<string>} */
  const absent = new Set();
  /** @type {Array<{ method: string, result: unknown }>} */
  const answers = [];
  const record = (/** @type {string} */ method, /** @type {unknown[]} */ args, /** @type {unknown} */ result) => {
    trace.push({ method, ...shapeOf(args), open: saysMoreFollows(result) });
    answers.push({ method, result });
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
  /** Every method's fields: `${method} ${path}` (leafPathsOf), over all the answers the window got. */
  const leaves = () =>
    [
      ...new Set(answers.flatMap(({ method, result }) => leafPathsOf(result).map((path) => `${method} ${path}`))),
    ].sort();
  return { store: proxy, trace, absent, leaves };
}

/**
 * The facts that say two builds were asked the same question, and only those: the logical input, the first call, and
 * how each method was first asked (page model, size, parameter names). Whether an answer was complete, or longer than the
 * size asked for, is a fact of the result: it is classified (old_dropped, marker_added) and listed with the Up (`facts`), never a
 * reason to leave the cell uncompared. A method that follows a cursor under another name is not a different request.
 * @param {{ trace: ReturnType<typeof recordCalls>["trace"], input: string }} options
 * @returns {Contract}
 */
export function contractOf({ trace, input }) {
  /** @type {Record<string, string>} */
  const methods = {};
  for (const call of trace) methods[call.method] ??= `${call.model}|${call.requested ?? ""}|${call.keys}`;
  const [first] = trace;
  return { input, first: first ? `${first.method}|${methods[first.method]}` : "", methods };
}

/**
 * Whether a method's last answer still said more follows, for any method of the trace.
 * @param {ReturnType<typeof recordCalls>["trace"]} trace
 */
export function endedOpen(trace) {
  /** @type {Map<string, boolean>} */
  const last = new Map();
  for (const call of trace) last.set(call.method, call.open);
  return [...last.values()].some(Boolean);
}

/**
 * @param {Contract} a
 * @param {Contract} b
 */
export function sameContract(a, b) {
  const shared = Object.keys(a.methods).filter((name) => Object.hasOwn(b.methods, name));
  return a.input === b.input && a.first === b.first && shared.every((name) => a.methods[name] === b.methods[name]);
}

/**
 * The calibration of one cell on one build: the count of an independent counter (child.mjs, `endpointCalibrate`) set against
 * the probe's vector of the same cell, for every component that decides a direction: counted[c] = probe[c] for each, or the
 * probe is not to be believed on this build and nothing it counted is evidence. Zero equals zero: a candidate that reads
 * without a statement is a valid answer, not a failed calibration.
 * @param {{ counted?: Vector, vector?: Vector }} input
 * @returns {{ equal: boolean, counted?: Vector, probe?: Vector, differing: string[] }}
 */
export function calibrationOf({ counted, vector }) {
  if (!counted || !vector) return { equal: false, counted, differing: ["missing"] };
  const differing = DIRECTIONAL.filter((name) => counted[name] !== vector[name]);
  return {
    equal: differing.length === 0,
    counted,
    probe: Object.fromEntries(
      DIRECTIONAL.flatMap((name) => (vector[name] === undefined ? [] : [[name, vector[name]]])),
    ),
    differing,
  };
}

/**
 * A tier whose probe was found wrong on any compared cell has no evidence at all: every cell of it becomes missing
 * evidence and red, whether or not `--check` is given.
 * @param {{ cells: Map<string, Cell>, failures: string[] }} input
 * @returns {Map<string, Cell>}
 */
export function gateCalibration({ cells, failures }) {
  if (failures.length === 0) return cells;
  const gap = failures.join("; ");
  return new Map([...cells.keys()].map((key) => [key, { ...cell("pending", "uncalibrated", true), gap }]));
}

/**
 * What differs between two contracts, field by field, for the report of a cell that cannot be compared.
 * @param {Contract} a
 * @param {Contract} b
 * @returns {string}
 */
export function contractGap(a, b) {
  const gaps = [];
  if (a.input !== b.input) gaps.push("the logical input differs");
  if (a.first !== b.first) gaps.push(`first call anchor "${a.first}" vs candidate "${b.first}"`);
  for (const name of Object.keys(a.methods).filter((method) => Object.hasOwn(b.methods, method)))
    if (a.methods[name] !== b.methods[name]) gaps.push(`${name} asked "${a.methods[name]}" vs "${b.methods[name]}"`);
  return gaps.join("; ");
}

/**
 * An Up has no automatic reason. One measurement per build cannot tell what each extra row costs apart from the fixed cost
 * of the read (four unknowns, two observations), so every bound built from the average cost per row picked a wrong
 * direction somewhere (the fixed cost counted as per-row, the anchor's own extra rows as the candidate's). What the cell
 * states is the facts (`facts`: both row counts, old_dropped, old_extra and each component's delta); whether a returned row
 * explains the work is for a person to trace cell by cell.
 * @param {{ delta: Vector }} input
 * @returns {"none" | "unexplained"}
 */
export function upReasonOf({ delta }) {
  return DIRECTIONAL.some((name) => (delta[name] ?? 0) > 0) ? "unexplained" : "none";
}

/**
 * Whether a cell delivered: the case has an independent truth that holds a row, the candidate's own window returned at least
 * one of those rows, no row of the truth was missed by both sides or dropped by the candidate, the cell passed the ledger's
 * judgement, and the candidate's answer has every field the anchor's has:
 * delivered ⇔ |truth| > 0 ∧ |ids_h ∩ truth| > 0 ∧ new_dropped = 0 ∧ both_missed = 0 ∧ judge.ok ∧ (fields_a \ fields_h) = ∅.
 * The projection is the window's answer and nothing else (child.mjs, `windowed`), so a row that only a read after the window
 * could tell is not a hit.
 * @param {{ truth: { ids: string[] } | undefined, candidate: { ids: string[] }, counts: Record<string, number>, ledgerOk: boolean, lacks: string[] }} input
 * @returns {boolean}
 */
export function deliveredOf({ truth, candidate, counts, ledgerOk, lacks }) {
  if (!truth || truth.ids.length === 0 || !ledgerOk || lacks.length > 0) return false;
  const wanted = new Set(truth.ids);
  const hits = candidate.ids.filter((id) => wanted.has(id)).length;
  return hits > 0 && (counts.new_dropped ?? 0) === 0 && (counts.both_missed ?? 0) === 0;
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
 * @property {{ anchorRows: number, candidateRows: number, oldDropped: number, oldExtra: number }} [facts] what the answers say, with no ratio: the two row counts and what the classification found
 * @property {string} [gap] the request-side difference that kept the cell from being compared
 * @property {{ anchor: boolean, candidate: boolean }} [open] a side's last answer still said more follows
 * @property {{ anchor: number, candidate: number }} [wallMs]
 * @property {Record<string, number>} [counts]
 * @property {boolean} [delivered] the candidate returned a row of the independent truth, and neither side missed one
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
 * @param {{ anchor: Array<Run | undefined>, candidate: Array<Run | undefined>, classifyPair: (anchor: Run, candidate: Run) => { counts: Record<string, number>, problems: string[] }, threw?: boolean }} input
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
  if (!sameContract(a1.contract, h1.contract))
    return { ...cell("no_equivalent", "contract_differs"), gap: contractGap(a1.contract, h1.contract) };
  // The same request answered with fewer fields is not the same contract: the cell lists each field the candidate lacks.
  const lacks = a1.leaves && h1.leaves ? lacksOf(a1.leaves, h1.leaves) : [];
  if (lacks.length > 0)
    return {
      ...cell("no_equivalent", "contract_differs"),
      gap: `the candidate's answer lacks ${lacks.length} field(s) of the anchor's: ${lacks.join(", ")}`,
    };
  if (all.some((run) => (run.uncounted ?? []).length > 0 || !run.vector))
    return {
      ...cell("pending", "uncounted"),
      gap: [...new Set(all.flatMap((run) => run.uncounted ?? []))].map((text) => text.slice(0, 100)).join("; "),
    };
  const unstable = [
    [a1, a2],
    [h1, h2],
  ].map(([x, y]) => !sameVector(/** @type {Vector} */ (x.vector), /** @type {Vector} */ (y.vector)));
  if (unstable[0] || unstable[1]) return cell("pending", "unstable", unstable[1]);
  if (!a1.projection || !h1.projection || !a1.leaves || !h1.leaves) return cell("pending", "error", true);
  // The ledger's judgement (classify.mjs, `judge`) is the one the Equivalence mode gives: a forbidden class, or a class whose
  // count is not the ledger's exact (or allowed) count for the tier, is a result the candidate must not give.
  const { counts, problems } = classifyPair(a1, h1);
  if (problems.length > 0) return { ...cell("pending", "result", true), counts, gap: problems.join(", ") };
  // Two empty answers prove nothing, unless the truth holds the row and both missed it (the appliesTo window tail): then
  // what each build spent to miss it is the evidence.
  const missedBoth = (counts.both_missed ?? 0) + (counts.marker_added ?? 0) > 0;
  if (a1.projection.ids.length === 0 && h1.projection.ids.length === 0 && !missedBoth)
    return { ...cell("pending", "empty"), counts };
  const anchorVector = /** @type {Vector} */ (a1.vector);
  const candidateVector = /** @type {Vector} */ (h1.vector);
  const delta = deltaOf(anchorVector, candidateVector);
  const values = DIRECTIONAL.flatMap((name) => delta[name] ?? []);
  const down = values.some((value) => value < 0);
  const up = values.some((value) => value > 0);
  return {
    delivered: deliveredOf({ truth: a1.truth, candidate: h1.projection, counts, ledgerOk: true, lacks }),
    ...cell("compared", "none"),
    direction: down && up ? "mixed" : down ? "down" : up ? "up" : "same",
    delta,
    anchor: anchorVector,
    candidate: candidateVector,
    upReason: upReasonOf({ delta }),
    facts: {
      anchorRows: a1.projection.ids.length,
      candidateRows: h1.projection.ids.length,
      oldDropped: counts.old_dropped ?? 0,
      oldExtra: counts.old_extra ?? 0,
    },
    open: { anchor: a1.open === true, candidate: h1.open === true },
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

/** The tier that holds the appliesTo window tail (`appliesToKnowledge` 2,001), the fixture the ruling names. */
export const WINDOW_TIER = "W";

/**
 * A Down is proven when at least two fixtures (tiers) delivered it and one of them is the appliesTo window (tier W):
 * |{t : delivered_t}| ≥ 2 ∧ W ∈ {t : delivered_t}. Two empty answers, a row both sides missed and a result the candidate
 * must not give all fail `delivered`, so they never prove a drop in work.
 * @param {{ rows: Array<{ name: string, tier: string, cell: Cell }> }} input
 * @returns {string[]} the cases with a Down (or a mixed) that this does not prove
 */
export function unprovenDowns({ rows }) {
  const names = new Set(
    rows.filter((row) => ["down", "mixed"].includes(row.cell.direction ?? "")).map((row) => row.name),
  );
  return [...names].filter((name) => {
    const tiers = new Set(
      rows
        .filter((row) => row.name === name && row.cell.state === "compared" && row.cell.delivered)
        .map((row) => row.tier),
    );
    return tiers.size < 2 || !tiers.has(WINDOW_TIER);
  });
}
