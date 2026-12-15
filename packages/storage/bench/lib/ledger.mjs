// The ledger algebra of the work records (docs/testing.md, "讀取工作量"). A ledger file is a table of sequences; a
// sequence is an ordered, append-only log of events, and nothing else is stored: not a value before, not a current
// value, not a direction.
//
//   event  = { to: { <measure>: <value>, ... }, issue, reason }   the measures that left their band, or a new sequence's all
//          | { retired: true, issue, reason }                     the tombstone: the sequence ends here
//   B(s,m) = the `to[m]` of the last event of log(s) that has m, after the last tombstone
//
// The three rules a ledger is held to, and what each costs:
//
//   R1  |measured(s, m) - B(s, m)| <= w(m, B)       a formula, in both directions (lib/work-gates.mjs, compareToLedger)
//   R2  for every ancestor version A, every s:       the two-pointer subsequence match (isSubsequence), O(|A| + |H|)
//       log_A(s) is a subsequence of log_HEAD(s)     per sequence and version (historyProblems)
//   R3  every log is well formed                     one pass, O(events) (logProblems)
//
// R2 is what makes the value of a sequence move only with an event the history did not have: if log_A is a subsequence
// of log_H and B_H(m) differs from B_A(m), the last event of log_H that has m is not one of A's, because A's last such
// event could only be matched at or before it. R3's "no two events of a log are equal" is what stops that event from
// being a copy of an old one.
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` as JSON with every object's keys sorted, so two events with the same content are the same text. */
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

export const isTombstone = (event) => isObject(event) && event.retired === true;

/**
 * B for every measure of `log`, after its last tombstone; `retired` when the last event is that tombstone, and the
 * last event's `pending` (the mark a re-recording ends: an event without one ends it). One pass, O(events).
 */
export function foldLog(log) {
  let values = {};
  let retired = false;
  let last;
  for (const event of Array.isArray(log) ? log : []) {
    if (!isObject(event)) continue;
    if (isTombstone(event)) {
      values = {};
      retired = true;
    } else {
      retired = false;
      if (isObject(event.to)) Object.assign(values, event.to);
    }
    last = event;
  }
  const pending =
    !retired && isObject(last?.pending) ? { ...last.pending, reason: last.reason, issue: last.issue } : undefined;
  return { values, retired, pending };
}

/**
 * The position in `small` of the first event that `big` does not hold in the same order, or -1 when `small` is a
 * subsequence of `big` (events equal as canonical JSON): two pointers, O(|small| + |big|).
 */
export function firstMissing(small, big) {
  const wanted = big.map(canonical);
  let at = 0;
  for (let index = 0; index < small.length; index += 1) {
    const key = canonical(small[index]);
    while (at < wanted.length && wanted[at] !== key) at += 1;
    if (at === wanted.length) return index;
    at += 1;
  }
  return -1;
}

const ISSUE = /^#\d+$/;
const EVENT_KEYS = new Set(["to", "retired", "issue", "reason", "pending"]);

/**
 * R3 for one log: a non-empty list of events, each with an issue and a reason and either `to` (a table of measures, each
 * value checked by `valueProblem(measure, value)`, which returns the problem or undefined) or `retired: true`, and no
 * two events equal.
 */
export function logProblems(name, log, valueProblem) {
  if (!Array.isArray(log) || log.length === 0) return [`${name}: a sequence is a non-empty list of events`];
  const problems = [];
  const seen = new Set();
  log.forEach((event, index) => {
    const at = `${name}, event ${index + 1}`;
    if (!isObject(event)) {
      problems.push(`${at}: not an object`);
      return;
    }
    for (const key of Object.keys(event))
      if (!EVENT_KEYS.has(key)) problems.push(`${at}: unknown field ${JSON.stringify(key)}`);
    if (
      typeof event.issue !== "string" ||
      !ISSUE.test(event.issue) ||
      typeof event.reason !== "string" ||
      event.reason.trim() === ""
    )
      problems.push(`${at}: needs an issue ("#n") and a reason`);
    if (isTombstone(event)) {
      if ("to" in event || "pending" in event) problems.push(`${at}: a tombstone has no to and no pending`);
    } else if (!isObject(event.to)) problems.push(`${at}: needs "to" (a table of measures) or retired: true`);
    else {
      if (Object.keys(event.to).length === 0 && event.pending === undefined) problems.push(`${at}: to is empty`);
      for (const [measure, value] of Object.entries(event.to)) {
        const problem = valueProblem(measure, value);
        if (problem) problems.push(`${at}: ${measure} ${problem}`);
      }
    }
    const key = canonical(event);
    if (seen.has(key)) problems.push(`${at}: the same event is listed twice; a repeat needs its own reason`);
    seen.add(key);
  });
  return problems;
}

/**
 * R2: the problems of `head` (a table of sequences) against `versions`, each `{ label, sequences }` an earlier version
 * of the file. Every sequence of a version is a subsequence of the head's, so no event is removed, reordered or
 * replaced, and no sequence vanishes (a retired one stays, as its tombstone).
 */
export function historyProblems(versions, head) {
  const problems = [];
  for (const { label, sequences } of versions)
    for (const [name, log] of sequences) {
      const now = head.get(name);
      if (now === undefined) {
        problems.push(
          `${name}: in ${label} but gone from the head; a sequence ends with a tombstone, it is never removed`,
        );
        continue;
      }
      const index = firstMissing(log, now);
      if (index >= 0)
        problems.push(
          `${name}: event ${index + 1} of ${label} (${canonical(log[index]).slice(0, 160)}) is gone from the head or out of order; a log is only appended to`,
        );
    }
  return problems;
}
