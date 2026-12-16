// The ledger algebra of the work records (docs/testing.md, "讀取工作量"). A ledger file is a table of sequences; a
// sequence is an ordered, append-only log of events, and nothing else is stored: not a value before, not a current
// value, not a direction.
//
//   event  = { to: { <measure>: <value>, ... }, issue, reason }   the measures that left their band, or a new sequence's all
//          | { retired: true, issue, reason }                     the tombstone: the sequence ends here
//   valid(s,e)  the event is well formed in the sequence s (eventProblems, the values s may hold): a pure function of s
//               and the event's content. One predicate, asked by R3 (a new event), B (foldLog) and R2b (valueConflicts).
//               An invalid event is inert: it is in the file and in the history, but it sets no value.
//   B(s,m) = the `to[m]` of the last valid event of log(s) that has m, after the last valid tombstone
//
// A log is written along a history that is a DAG, not a line: two branches append to one log without knowing each
// other, and a merge has to put their events in some order. The order is not the information. What a later event may
// rely on is what its writer could see, so the ledger keeps exactly that, from the versions the history already holds.
// Each version of a log is projected to its distinct events (the first occurrence of each, equal as canonical JSON).
//
//   K(e)  = the intersection over every version V that holds e (the ancestors and the head) of the events V lists
//           before e: what was known when e was written. e covers r when r is in K(e).
//   E_m   = the valid events of the head that have the measure m, and its tombstones (their value for m is "gone").
//           The pending mark is one more measure, PENDING: every valid event states it (its mark with the event's issue
//           and reason, or none; a tombstone states none), because B's mark is the last valid event's.
//
// The three rules a ledger is held to, and what each costs (n events in one log, D distinct versions, S sequences):
//
//   R1   |measured(s, m) - B(s, m)| <= w(m, B)      a formula, in both directions (lib/work-gates.mjs, compareToLedger)
//   R2a  for every ancestor A, every s: set(log_A(s)) is a subset of set(log_HEAD(s))
//        no event is removed or replaced, and no sequence vanishes; a hash set per version, O(|A|).
//   R2b  for every s, m: each event of E_m that no event of E_m covers has the value B(s, m)
//        the maximal events agree. K(e) is the prefix intersection of bit sets (valueConflicts), O(D x S x ceil(n/64)).
//   R3   the head is well formed (logShapeProblems, eventsProblems): a non-empty list of distinct events, and every
//        event no ancestor holds is valid(s, e). A malformed event stays in the history, inert, until an event corrects it.
//
// R2a and R2b together are what make a value move only with an event the history did not have: if B_HEAD(m) differs from
// the B_A(m) of an ancestor, A's last event with m has a value other than B, so some event of E_m covers it (R2b),
// and the covering event is one that A does not have (it would otherwise precede A's last one). Branches that moved the
// same measure to different values leave two events that cover each other nowhere; the merge is red until one more event
// states the value (the write tool appends it, `updateLedger`), and that event covers both.

/**
 * @typedef {{ to?: Record<string, unknown>, retired?: true, issue: string, reason: string, pending?: { until: string } }} LedgerEvent
 * @typedef {Map<string, LedgerEvent[]>} Sequences a table of sequences: a file's name -> log
 * @typedef {(measure: string, value: unknown) => string | undefined} ValueProblem the values a sequence may hold: the problem, or undefined
 * @typedef {(sequence: string, event: unknown) => boolean} Valid valid(s, e), the one predicate
 * @typedef {{ label: string, sequences: Sequences }} LedgerVersion an earlier version of a file
 * @typedef {{ sequence: string, measure: string, index: number, event: unknown, value: string, to: string }} LedgerConflict
 */

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `value` as JSON with every object's keys sorted, so two events with the same content are the same text.
 * @param {unknown} value
 * @returns {string}
 */
export function canonical(value) {
  return JSON.stringify(value, (_, item) =>
    isObject(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}

/** @param {unknown} event */
export const isTombstone = (event) => isObject(event) && event.retired === true;

/** The pseudo-measure of an event's `pending` mark: valueProblem(PENDING, mark) says whether a sequence may hold one. */
export const PENDING = "(pending)";

const ISSUE = /^#\d+$/;
const EVENT_KEYS = new Set(["to", "retired", "issue", "reason", "pending"]);

/**
 * The problems of one event, none when it is valid: an object with an issue and a reason and either `to` (a table of
 * measures, each value checked by `valueProblem(measure, value)`, which returns the problem or undefined) or
 * `retired: true`, and no field it does not know. An event's `pending` is a value too, of the measure PENDING.
 * @param {any} event
 * @param {ValueProblem} [valueProblem]
 * @returns {string[]}
 */
export function eventProblems(event, valueProblem = () => undefined) {
  if (!isObject(event)) return ["not an object"];
  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(event)) if (!EVENT_KEYS.has(key)) problems.push(`unknown field ${JSON.stringify(key)}`);
  if (
    typeof event.issue !== "string" ||
    !ISSUE.test(event.issue) ||
    typeof event.reason !== "string" ||
    event.reason.trim() === ""
  )
    problems.push(`needs an issue ("#n") and a reason`);
  if (isTombstone(event)) {
    if ("to" in event || "pending" in event) problems.push("a tombstone has no to and no pending");
  } else if (!isObject(event.to)) problems.push(`needs "to" (a table of measures) or retired: true`);
  else {
    if (Object.keys(event.to).length === 0 && event.pending === undefined) problems.push("to is empty");
    for (const [measure, value] of Object.entries(event.to)) {
      const problem = valueProblem(measure, value);
      if (problem) problems.push(`${measure} ${problem}`);
    }
    const marked = event.pending === undefined ? undefined : valueProblem(PENDING, event.pending);
    if (marked) problems.push(`pending ${marked}`);
  }
  return problems;
}

/**
 * Whether `event` is valid: no problem (eventProblems), the values checked by `valueProblem` when given.
 * @param {any} event
 * @param {ValueProblem} [valueProblem]
 * @returns {boolean}
 */
export const isValid = (event, valueProblem) => eventProblems(event, valueProblem).length === 0;

/**
 * B for every measure of `log`, after its last tombstone; `retired` when the last valid event is that tombstone, and that
 * event's `pending` (the mark a re-recording ends: an event without one ends it). Invalid events are skipped. One pass,
 * O(events). `valueProblem` is required: the one predicate valid(s, e) is passed in, never defaulted to a looser one.
 * @param {unknown} log
 * @param {ValueProblem} valueProblem
 * @returns {{ values: Record<string, any>, retired: boolean, pending?: { until: string, reason: string, issue: string } }}
 */
export function foldLog(log, valueProblem) {
  if (typeof valueProblem !== "function")
    throw new TypeError("foldLog needs valueProblem(measure, value): the values the sequence may hold");
  /** @type {Record<string, any>} */
  let values = {};
  let retired = false;
  /** @type {any} */
  let last;
  for (const event of Array.isArray(log) ? log : []) {
    if (!isValid(event, valueProblem)) continue;
    if (isTombstone(event)) {
      values = {};
      retired = true;
    } else {
      retired = false;
      Object.assign(values, event.to);
    }
    last = event;
  }
  const pending =
    !retired && last?.pending !== undefined ? { ...last.pending, reason: last.reason, issue: last.issue } : undefined;
  return { values, retired, pending };
}

/**
 * The events of `log` that are objects, the first occurrence of each (equal as canonical JSON), with their canonical text.
 * @param {unknown} log
 * @returns {Array<{ event: any, key: string }>}
 */
function distinctEvents(log) {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {Array<{ event: any, key: string }>} */
  const out = [];
  for (const event of Array.isArray(log) ? log : []) {
    const key = canonical(event);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ event, key });
  }
  return out;
}

const GONE = "gone";
const NONE = "none";

/**
 * The key of a (sequence, measure) pair: what a write tool looks up in the set of `valueConflicts`' pairs.
 * @param {string} sequence
 * @param {string} measure
 * @returns {string}
 */
export const conflictKey = (sequence, measure) => `${sequence}|${measure}`;

/**
 * The sequence of a `conflictKey` (a measure has no "|", a sequence may).
 * @param {string} key
 * @returns {string}
 */
export const conflictSequence = (key) => key.slice(0, key.lastIndexOf("|"));

/**
 * What a valid `event` states for `measure`, or undefined when it has no statement on it (it is not in E_m): a tombstone
 * states "gone" for every measure and no mark; an event states its `to[m]`, and for PENDING its mark with the event's own
 * issue and reason (B's mark carries them) or none.
 * @param {any} event
 * @param {string} measure
 * @returns {string | undefined}
 */
function stated(event, measure) {
  if (measure === PENDING)
    return isTombstone(event) || event.pending === undefined
      ? NONE
      : canonical([event.pending, event.issue, event.reason]);
  if (isTombstone(event)) return GONE;
  return measure in event.to ? canonical(event.to[measure]) : undefined;
}

/**
 * R2b: the valid events of the head's log of `name` whose value for a measure (PENDING included) differs from B(s, m)
 * and that no event of E_m covers (their writers' successors never saw them), each `{ sequence, measure, index, event,
 * value, to }`: the event's place in the log (0-based), its value for the measure and B. `versions` are the earlier
 * versions of the file, `{ label, sequences }`, and `head` the table of the head's sequences; `valid(sequence, event)` is
 * the event's validity in its sequence.
 *
 * K by one pass over each version with a growing bit set: `known[e] &= prefix; prefix |= bit(e)`, the head being one of
 * the versions. This is the one function the check (historyProblems) and the write tool (updateLedger) ask.
 * @param {LedgerVersion[]} versions
 * @param {Sequences} head
 * @param {Valid} valid
 * @returns {LedgerConflict[]}
 */
export function valueConflicts(versions, head, valid) {
  if (typeof valid !== "function")
    throw new TypeError("valueConflicts needs valid(sequence, event): the one predicate");
  /** @type {LedgerConflict[]} */
  const conflicts = [];
  for (const [name, log] of head) {
    const events = distinctEvents(log);
    const place = new Map(events.map(({ key }, index) => [key, index]));
    const known = new Array(events.length).fill(undefined);
    const scan = (/** @type {LedgerEvent[] | undefined} */ sequence) => {
      let prefix = 0n;
      for (const { key } of distinctEvents(sequence)) {
        const index = place.get(key);
        if (index === undefined) continue;
        known[index] = known[index] === undefined ? prefix : known[index] & prefix;
        prefix |= 1n << BigInt(index);
      }
    };
    scan(log);
    for (const { sequences } of versions) scan(sequences.get(name));
    const checked = events
      .map(({ event, key }, index) => ({ event, key, index }))
      .filter(({ event }) => valid(name, event));
    const measures = new Set([
      PENDING,
      ...checked.flatMap(({ event }) => (isTombstone(event) ? [] : Object.keys(event.to))),
    ]);
    for (const measure of measures) {
      /** @type {Array<{ index: number, event: any, value: string }>} */
      const own = [];
      for (const { event, index } of checked) {
        const value = stated(event, measure);
        if (value !== undefined) own.push({ index, event, value });
      }
      if (own.length === 0) continue;
      const last = own[own.length - 1].value;
      const covered = own.reduce((union, { index }) => union | known[index], 0n);
      for (const { index, event, value } of own)
        if (value !== last && ((covered >> BigInt(index)) & 1n) === 0n)
          conflicts.push({ sequence: name, measure, index, event, value, to: last });
    }
  }
  return conflicts;
}

/**
 * R2: the problems of `head` (a table of sequences) against `versions`, each `{ label, sequences }` an earlier version
 * of the file. R2a: every event of a version's sequence is one of the head's (a sequence that is gone is a problem; a
 * retired one stays, as its tombstone). R2b: the maximal events of a measure agree (valueConflicts).
 * @param {LedgerVersion[]} versions
 * @param {Sequences} head
 * @param {Valid} valid
 * @returns {string[]}
 */
export function historyProblems(versions, head, valid) {
  if (typeof valid !== "function")
    throw new TypeError("historyProblems needs valid(sequence, event): the one predicate");
  /** @type {string[]} */
  const problems = [];
  const held = new Map([...head].map(([name, log]) => [name, new Set(distinctEvents(log).map(({ key }) => key))]));
  for (const { label, sequences } of versions)
    for (const [name, log] of sequences) {
      const now = held.get(name);
      if (now === undefined) {
        problems.push(
          `${name}: in ${label} but gone from the head; a sequence ends with a tombstone, it is never removed`,
        );
        continue;
      }
      const index = log.findIndex((event) => !now.has(canonical(event)));
      if (index >= 0)
        problems.push(
          `${name}: event ${index + 1} of ${label} (${canonical(log[index]).slice(0, 160)}) is gone from the head; a log is only appended to`,
        );
    }
  for (const { sequence, measure, index, event, value, to } of valueConflicts(versions, head, valid))
    problems.push(
      `${sequence}: ${measure} is ${value === GONE ? "retired" : value} in event ${index + 1} (${canonical(event).slice(0, 160)}), ${to === GONE ? "retired" : to} in the last event, and no later event was written knowing it; append an event that states the value (--update-baseline writes it)`,
    );
  return problems;
}

/**
 * R3 for one log: a non-empty list of events, no two equal (a repeat needs its own reason).
 * @param {string} name
 * @param {unknown} log
 * @returns {string[]}
 */
export function logShapeProblems(name, log) {
  if (!Array.isArray(log) || log.length === 0) return [`${name}: a sequence is a non-empty list of events`];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const problems = [];
  log.forEach((event, index) => {
    const key = canonical(event);
    if (seen.has(key))
      problems.push(`${name}, event ${index + 1}: the same event is listed twice; a repeat needs its own reason`);
    seen.add(key);
  });
  return problems;
}

/**
 * R3 for the events of one log that `judged` selects (the ones no ancestor holds; every one when omitted): each must be
 * valid (eventProblems).
 * @param {string} name
 * @param {unknown} log
 * @param {ValueProblem} [valueProblem]
 * @param {(event: any) => boolean} [judged]
 * @returns {string[]}
 */
export function eventsProblems(name, log, valueProblem, judged = () => true) {
  if (!Array.isArray(log)) return [];
  return log.flatMap((event, index) =>
    judged(event) ? eventProblems(event, valueProblem).map((problem) => `${name}, event ${index + 1}: ${problem}`) : [],
  );
}

/**
 * R3 for one log in full: its shape and every event (a log read without a history to ask what is new).
 * @param {string} name
 * @param {unknown} log
 * @param {ValueProblem} [valueProblem]
 * @returns {string[]}
 */
export const logProblems = (name, log, valueProblem) => [
  ...logShapeProblems(name, log),
  ...eventsProblems(name, log, valueProblem),
];
