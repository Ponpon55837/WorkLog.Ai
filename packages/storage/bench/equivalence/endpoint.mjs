/**
 * The cold-read work mode of the equivalence harness: the vector one case costs a build on its first read in a new
 * process, and the rule that says when two builds' vectors may be compared (docs/testing.md, "端點證明").
 *
 * comparable ⇔ same scope (the same rows and the same completeness) ∧ no uncounted work on either side ∧ W¹ = W² on each
 * side, with a band of 0.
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
 * The components an independent counter counts apart from the probe (child.mjs, `endpointCalibrate`: its own statement
 * wrappers and `total_changes()`, importing nothing the probe is made of). On the probe case the probe's vector equals the
 * counter's on each of them. `vmSteps` and `changes` read the same SQLite counters on both sides, so what the probe case
 * checks is the aggregation of the probe's wrappers, not SQLite itself.
 */
export const COUNTED = ["executions", "rows", "bytes", "vmSteps", "changes"];

/**
 * The components the probe case must count above zero: a probe that counts nothing is equal to a counter that counts nothing.
 * `changes` is left out because a read of the probe case writes nothing, so its count is zero by design; `vmSteps` is
 * required only where the Node has the statement stat (26.8 and later).
 */
export const NONZERO = ["executions", "rows", "bytes", "vmSteps"];

export const STATES = ["compared", "no_equivalent", "excluded", "pending"];

/** The closed set of reasons a cell is not compared; a cause outside it is a harness error. */
export const REASONS = [
  "none",
  "answers_differ",
  "anchor_lacks_method",
  "no_data",
  "uncounted",
  "uncalibrated",
  "unstable",
  "error",
  "result",
  "write_path",
  "missing",
];

export const DIRECTIONS = ["none", "same", "down", "up", "mixed"];

/**
 * @typedef {Partial<Record<(typeof COMPONENTS)[number], number>>} Vector
 * @typedef {{ executions: number, rows: number, sortedRows: number, aggregatedRows: number, bytes: number, vmSteps?: number, changes: number }} Counts
 * @typedef {Counts & { writers: unknown[] }} Totals what the process-wide read probe counted
 * @typedef {object} Run what one child process reported for one case
 * @property {boolean} [skipped] the selector found nothing
 * @property {{ name: string, message: string }} [error]
 * @property {string[]} [absent] store properties the case read that the build does not have
 * @property {string[]} [uncounted]
 * @property {Vector} [vector]
 * @property {number} [wallMs]
 * @property {{ ids: string[] }} [projection]
 * @property {string[]} [leaves] the fields of the answers the window got (`recordCalls`, `leafPathsOf`)
 * @property {{ ids: string[] }} [truth]
 * @property {boolean} [open] a method's last answer still said more follows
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
 * @returns {Promise<{ counted: true, value: T, vector: Vector, wallMs: number } | { counted: false, uncounted: string[], value: T }>}
 */
export async function measureWindow({ run, probe, setBudgetProbe, segmentsOf, now }) {
  /** @type {B[]} */
  const budgets = [];
  setBudgetProbe(budgets);
  let wallMs = 0;
  /** @type {{ answer: T } | undefined} */
  let answered;
  try {
    const { value, totals } = await probe(async () => {
      const started = now();
      const result = await run();
      wallMs = now() - started;
      answered = { answer: result };
      return result;
    });
    const units = budgets.reduce((sum, budget) => sum + budget.units, 0);
    return { counted: true, value, vector: vectorOf(totals, units, segmentsOf(totals.writers)), wallMs };
  } catch (error) {
    // The probe throws when its window ends with work it could not count: the read has finished and its answer stands, so the
    // answer is returned with the uncounted work, and the ledger's judgement is still given the rows it read.
    const uncounted = /** @type {{ uncounted?: unknown }} */ (error)?.uncounted;
    if (Array.isArray(uncounted) && answered)
      return { counted: false, uncounted: uncounted.map(String), value: answered.answer };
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
 * The fields an answer has, as paths: every leaf (a scalar or null) of the value, with an array index written `[]`, so the
 * paths do not depend on how many rows came back. An empty array or object holds no leaf. The paths are for the report of
 * a cell and decide nothing. O(size of the value).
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
    found.add(path);
  };
  walk(value, "");
  return [...found].sort();
}

/**
 * The fields the anchor's answers have that the candidate's do not, a fact for the report of a cell that never decides whether
 * it is compared. A leaf is `${method} ${path}`. With P(m) the paths of method m and M the methods that answered with a field:
 * lacks = ∪_{m ∈ M_a} (P_a(m) ∖ Q(m)), Q(m) = P_h(m) when the candidate called m too, else ∪_{m' ∈ M_h} P_h(m').
 * A method both builds called is compared with itself, so a field one of two methods stopped returning is listed though
 * the other still returns the path; a method only the anchor called (the candidate read the same thing another way) is
 * compared with everything the candidate returned, so the move is not a loss. Paths are printed with their method.
 * O(leaves).
 * @param {string[]} anchor
 * @param {string[]} candidate
 * @returns {string[]}
 */
export function lacksOf(anchor, candidate) {
  const split = (/** @type {string} */ leaf) => {
    const at = leaf.indexOf(" ");
    if (at < 0) throw new Error(`A leaf is "<method> <path>": ${leaf}`);
    return [leaf.slice(0, at), leaf.slice(at + 1)];
  };
  /** @type {Map<string, Set<string>>} */
  const byMethod = new Map();
  const everything = new Set();
  for (const leaf of candidate) {
    const [method, path] = split(leaf);
    const paths = byMethod.get(method) ?? new Set();
    paths.add(path);
    byMethod.set(method, paths);
    everything.add(path);
  }
  return anchor.filter((leaf) => {
    const [method, path] = split(leaf);
    return !(byMethod.get(method) ?? everything).has(path);
  });
}

/**
 * Wraps a store so every method call is recorded: which method, whether its answer says more follows, and the answer
 * itself (`answers`, in call order: the body the ordinary mode compares, body.mjs). The methods run on the store itself, so
 * private fields keep working.
 * @template {object} S
 * @param {S} store
 */
export function recordCalls(store) {
  /** @type {Array<{ method: string, open: boolean }>} */
  const trace = [];
  /** @type {Set<string>} */
  const absent = new Set();
  /** @type {Array<{ method: string, result: unknown }>} */
  const answers = [];
  const record = (/** @type {string} */ method, /** @type {unknown} */ result) => {
    trace.push({ method, open: saysMoreFollows(result) });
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
        return result instanceof Promise ? result.then((done) => record(method, done)) : record(method, result);
      };
    },
  });
  /** Every method's fields: `${method} ${path}` (leafPathsOf), over all the answers the window got. */
  const leaves = () =>
    [
      ...new Set(answers.flatMap(({ method, result }) => leafPathsOf(result).map((path) => `${method} ${path}`))),
    ].sort();
  return { store: proxy, trace, absent, leaves, answers: () => answers.map(({ result }) => result) };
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
 * Whether two builds read the same scope, decided by their answers and not by how they were asked: the same rows (the ids of
 * the window's projection, as multisets) and the same completeness (the read ended open on both or on neither: one boolean
 * for the whole read, whichever methods it called, as a page walk and a cursor walk call different ones). A page walk and a
 * cursor walk that read the same 100 rows are the same read; a build that ignores `limit` and answers 200 is not.
 * A completeness the candidate adds is accepted where the ledger registers `marker_added` for this case on this tier: the
 * candidate says in so many words that more follows, which the ledger's exact count already holds it to. The other way round
 * (the anchor says more follows and the candidate does not) is not an added marker and is never accepted.
 * same ⇔ sorted(ids_a) = sorted(ids_h) ∧ (open_a = open_h ∨ (marker ∧ ¬open_a ∧ open_h)). O(n log n) in the rows.
 * @param {{ ids: string[], open: boolean }} a
 * @param {{ ids: string[], open: boolean }} h
 * @param {boolean} [marker] the ledger registers marker_added for the case on the tier
 */
export function sameScope(a, h, marker = false) {
  const added = marker && !a.open && h.open;
  if ((a.open !== h.open && !added) || a.ids.length !== h.ids.length) return false;
  const left = [...a.ids].sort();
  const right = [...h.ids].sort();
  return left.every((id, index) => id === right[index]);
}

/**
 * The probe check of one build on one tier, before any case is measured: the independent counter's count of the probe case
 * set against the probe's vector of the same case. Each component of `COUNTED` is equal, and each of `NONZERO` that the
 * probe reports is above zero, or the probe is not to be believed on this build and nothing it counts is evidence.
 * ok ⇔ ∀c ∈ COUNTED: counted_c = probe_c  ∧  ∀c ∈ NONZERO with probe_c defined: probe_c > 0.
 * @param {{ counted?: Partial<Record<string, number>>, vector?: Vector }} input
 * @returns {{ ok: boolean, counted?: Partial<Record<string, number>>, probe?: Vector, differing: string[], zero: string[] }}
 */
export function probeOf({ counted, vector }) {
  if (!counted || !vector) return { ok: false, counted, differing: ["missing"], zero: [] };
  const differing = COUNTED.filter((name) => counted[name] !== vector[name]);
  const zero = NONZERO.filter((name) => vector[name] !== undefined && vector[name] <= 0);
  return { ok: differing.length === 0 && zero.length === 0, counted, probe: vector, differing, zero };
}

/**
 * The statement methods the probe wraps, read from the probe's own statement and not from a list: a method of the statement
 * that the probe hands back as something other than the engine's own bound function is one it wrapped. A new way of reading
 * that the probe starts to wrap shows up here by itself.
 * @param {object} statement a statement prepared inside a probe
 * @returns {string[]} sorted
 */
export function wrappedOf(statement) {
  const wrapped = (/** @type {string} */ name) => {
    const value = Reflect.get(statement, name);
    return typeof value === "function" && !value.name.startsWith("bound ");
  };
  return Object.getOwnPropertyNames(Object.getPrototypeOf(statement)).filter(wrapped).sort();
}

/**
 * What the probe case set walked that the probe wraps: the probe is believed only on the ways of reading the independent counter
 * saw the cases go, so wrapped ⊆ walked. A way the probe wraps that no probe case went down is a path the equality above
 * says nothing about (an iterator that counted a row too few passed while the probe case read only with `all`).
 * Without either set nothing is known, which is not a pass.
 * @param {{ wrapped?: string[], walked?: string[] }} input
 * @returns {string[]} the wrapped methods no case walked
 */
export function coverageOf({ wrapped, walked }) {
  if (!wrapped || !walked) return ["missing"];
  return wrapped.filter((method) => !walked.includes(method));
}

/**
 * The vector of several probe cases added up, component by component; a component that any case lacks is left out.
 * @param {Array<Partial<Record<string, number>> | undefined>} parts
 * @returns {Partial<Record<string, number>> | undefined} undefined when a case has none
 */
export function sumOf(parts) {
  if (parts.length === 0 || parts.some((part) => part === undefined)) return undefined;
  const lists = /** @type {Array<Partial<Record<string, number>>>} */ (parts);
  const names = [...new Set(lists.flatMap((part) => Object.keys(part)))];
  return Object.fromEntries(
    names
      .filter((name) => lists.every((part) => part[name] !== undefined))
      .map((name) => [name, lists.reduce((sum, part) => sum + /** @type {number} */ (part[name]), 0)]),
  );
}

/**
 * A tier whose probe check failed has no evidence at all: every case of it is a red cell whatever `--check` says.
 * @param {{ cases: string[], tier: string, failures: string[] }} input
 * @returns {Map<string, Cell>}
 */
export function uncalibratedCells({ cases, tier, failures }) {
  const gap = failures.join("; ");
  return new Map(cases.map((name) => [`${tier}|${name}`, { ...cell("pending", "uncalibrated", true), gap }]));
}

/**
 * The components that went up and by how much, which is all an Up says: no ratio and no cause. One measurement per build
 * cannot tell what each extra row costs apart from the fixed cost of the read, so no bound or attribution is computed; why a
 * component went up is for a person to trace. Components listed in `COMPONENTS` order.
 * @param {Vector} delta
 * @returns {Array<[string, number]>}
 */
export function risesOf(delta) {
  return COMPONENTS.flatMap((name) => ((delta[name] ?? 0) > 0 ? [[name, /** @type {number} */ (delta[name])]] : []));
}

/**
 * The components that went down and by how much.
 * @param {Vector} delta
 * @returns {Array<[string, number]>}
 */
export function fallsOf(delta) {
  return COMPONENTS.flatMap((name) => ((delta[name] ?? 0) < 0 ? [[name, /** @type {number} */ (delta[name])]] : []));
}

/**
 * @typedef {{ counts: Record<string, number>, problems: string[], marker?: string }} Verdict what the ledger's judgement (classify.mjs, `judge`) found of the first runs of the two builds; `marker` is the issue under which the ledger registers marker_added for the case on the tier
 * @typedef {object} Cell
 * @property {"compared" | "no_equivalent" | "excluded" | "pending"} state
 * @property {string} reason
 * @property {boolean} red a harness error or a result the candidate must not give, not a missing piece of evidence
 * @property {"same" | "down" | "up" | "mixed"} [direction]
 * @property {Vector} [delta]
 * @property {Vector} [anchor]
 * @property {Vector} [candidate]
 * @property {string} [gap] what kept the cell from being compared, or what the ledger's judgement found
 * @property {{ anchor: boolean, candidate: boolean }} [open] the read ended open on a side (a method's last answer still said more follows)
 * @property {string} [scopeBy] the completeness differed and the cell is compared by the ledger's marker_added of this issue
 * @property {{ anchor: number, candidate: number }} [wallMs]
 * @property {Record<string, number>} [counts]
 * @property {boolean} [hit] the answer holds a row (the same rows on both builds): the layer has a hit
 * @property {string[]} [lacks] the fields the anchor's answer has that the candidate's does not (a report, not a gate)
 */

/**
 * What a run answered, as the Equivalence mode reads it: the projection, or for a side whose selector found nothing the empty
 * answer `{ ids: [], facts: { skipped: 1 } }`, or for a read that threw `{ ids: [], facts: { threw: 1 } }`. Nothing else.
 * @param {Run} run
 * @returns {{ ids: string[], facts?: Record<string, number> }}
 */
export function answerOf(run) {
  if (run.projection) return run.projection;
  if (run.skipped) return { ids: [], facts: { skipped: 1 } };
  if (run.error) return { ids: [], facts: { threw: 1 } };
  throw new Error("A run has an answer, was skipped or threw; this one is none of them.");
}

/**
 * The anchor's independent truth of a run, where the selector found nothing the truth is as empty as the answer.
 * @param {Run} run
 */
export function truthOf(run) {
  return run.truth ?? (run.skipped ? { ids: [], facts: { skipped: 1 } } : undefined);
}

/** @returns {Cell} */
const cell = (/** @type {Cell["state"]} */ state, /** @type {string} */ reason, red = false) => ({
  state,
  reason,
  red,
});

/**
 * Decides one case on one tier from the two runs of each build and the ledger's judgement of the first two. A cell is exactly
 * one of compared, no_equivalent, excluded or pending, and a missing run is never a quiet pass. Whatever the cell has an answer
 * for, the ledger's judgement is given before anything else is looked at (how the work was counted, whether the two builds
 * read the same rows): a candidate that answers wrongly is red however it was counted or what was asked.
 * @param {{ anchor: Array<Run | undefined>, candidate: Array<Run | undefined>, verdict?: Verdict }} input
 * @returns {Cell}
 */
export function judgeCell({ anchor, candidate, verdict }) {
  // The ledger's judgement is the first thing looked at, before a missing run, an error or a selector that found nothing is
  // told apart: those causes name why a cell was not compared, and a cell the ledger found wrong is red whatever its cause.
  if (verdict && verdict.problems.length > 0)
    return { ...cell("pending", "result", true), counts: verdict.counts, gap: verdict.problems.join(", ") };
  const runs = [...anchor, ...candidate];
  if (anchor.length !== 2 || candidate.length !== 2 || runs.some((run) => run === undefined))
    return cell("pending", "missing", true);
  const [a1, a2] = /** @type {Run[]} */ (anchor);
  const [h1, h2] = /** @type {Run[]} */ (candidate);
  const all = [a1, a2, h1, h2];
  // A cell with no verdict was never judged: a harness error, never a pass.
  if (!verdict) return cell("pending", "error", true);
  const { counts } = verdict;
  const failed = all.find((run) => run.error);
  if (failed) {
    const lacks = a1.error?.name === "TypeError" && (a1.absent ?? []).length > 0 && h1.error === undefined;
    return lacks ? cell("no_equivalent", "anchor_lacks_method") : cell("pending", "error", true);
  }
  if (all.some((run) => run.skipped)) return cell("pending", "no_data");
  if (!a1.projection || !h1.projection || !a1.leaves || !h1.leaves) return cell("pending", "error", true);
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
  // The fields the anchor's answer has and the candidate's lacks are a fact of the cell, listed with it; they decide nothing.
  const lacks = lacksOf(a1.leaves, h1.leaves);
  const anchorVector = /** @type {Vector} */ (a1.vector);
  const candidateVector = /** @type {Vector} */ (h1.vector);
  const shared = {
    lacks,
    anchor: anchorVector,
    candidate: candidateVector,
    open: { anchor: a1.open === true, candidate: h1.open === true },
    wallMs: {
      anchor: Math.min(a1.wallMs ?? 0, a2.wallMs ?? 0),
      candidate: Math.min(h1.wallMs ?? 0, h2.wallMs ?? 0),
    },
    counts,
  };
  // The scope is the answers' own: the same rows and the same completeness. Two builds that answered different rows were
  // not asked the same thing as far as the work goes: both vectors and the classification are listed, no direction is.
  const scope = { ids: a1.projection.ids, open: a1.open === true };
  const same = { ids: h1.projection.ids, open: h1.open === true };
  if (!sameScope(scope, same, verdict.marker !== undefined))
    return { ...cell("no_equivalent", "answers_differ"), ...shared };
  const delta = deltaOf(anchorVector, candidateVector);
  const down = fallsOf(delta).length > 0;
  const up = risesOf(delta).length > 0;
  return {
    ...cell("compared", "none"),
    ...shared,
    ...(scope.open !== same.open && verdict.marker !== undefined ? { scopeBy: verdict.marker } : {}),
    hit: h1.projection.ids.length > 0,
    direction: down && up ? "mixed" : down ? "down" : up ? "up" : "same",
    delta,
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
 * A Down is claimed by a case with a cell whose direction is `down` (a mixed or an up cell claims none), and is proven when
 * at least two tiers witness it, a witness being a cell that is compared (the same rows and completeness on both builds, the
 * ledger's judgement passed), whose direction is down, and whose answer holds a row:
 * witness(c, t) ⇔ state_t = compared ∧ hit_t ∧ direction_t = down;  proven(c) ⇔ |{t : witness(c, t)}| ≥ 2.
 * One predicate is used for the claim and the witness, so a tier that did less on a case is the only kind of tier that can
 * vouch for a case that did less. The rows are the anchor's as well, so 1.7.33 is the reference and no independent truth is
 * asked for (the ruling, question 2). Two empty answers, a read whose answers differ and a result the candidate must not give
 * have no hit (the hit is |ids| > 0, and ids are the answer's rows by I', Projection.ids in classify.mjs: a count whose every
 * group is zero has none). A row of the truth that both builds missed (the appliesTo window tail) does not take the hit away, and a cell
 * compared on the ledger's marker_added can witness: the report notes both on the cell. O(cells).
 * @param {{ rows: Array<{ name: string, tier: string, cell: Cell }> }} input
 * @returns {{ proven: string[], unproven: string[], witnesses: Map<string, string[]> }} the cases with a Down cell, apart by whether this proves it, and the tiers that witness each (sorted)
 */
export function downsOf({ rows }) {
  const names = new Set(rows.filter((row) => row.cell.direction === "down").map((row) => row.name));
  /** @type {Map<string, string[]>} */
  const witnesses = new Map(
    [...names].map((name) => [
      name,
      [
        ...new Set(
          rows
            .filter(
              (row) =>
                row.name === name &&
                row.cell.state === "compared" &&
                row.cell.hit === true &&
                row.cell.direction === "down",
            )
            .map((row) => row.tier),
        ),
      ].sort(),
    ]),
  );
  const proves = (/** @type {string} */ name) => (witnesses.get(name)?.length ?? 0) >= 2;
  return {
    proven: [...names].filter(proves),
    unproven: [...names].filter((name) => !proves(name)),
    witnesses,
  };
}
