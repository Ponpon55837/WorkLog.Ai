// Seeded steps on two machines and the checks after each. The model and the product run the same steps. A step names a
// request by the label its `create` gave it and does nothing when there is none, so any subsequence is a valid sequence
// (what `shrink` of ../exit-open-requests needs).
import { ENTRIES, randomOf } from "../exit-open-requests/sequences.mjs";
import {
  carried,
  doubledScopes,
  doublingRetries,
  holdsPlace,
  lostResults,
  misconsolidated,
  miscounted,
  misjoined,
  mixed,
  revived,
  same,
  uncompleted,
  undeclared,
  undoneReopenings,
  unpublished,
  unsettled,
  ununited,
  written,
} from "./truth.mjs";

const MACHINES = ["a", "b"];
const MINUTE = 60_000;
const START = Date.UTC(2030, 0, 1, 12);

/** What must hold after every step, for every table (a table without the contract cannot break it). */
export const PROPERTIES = [
  "closed-stays-closed",
  "closed-content-kept",
  "completed-stays-completed",
  "two-completed-one-by-key",
  "results-stay",
  "results-united",
  "count-is-its-results",
  "no-open-one-carried",
  "one-open-per-scope",
  "one-open-after-a-retry",
  "published-is-completed",
  "reopening-kept",
  "local-steps-as-declared",
  "repeat-writes-nothing",
  "preview-equals-writes",
  "settles-closed",
  "settles-merge",
];
/** Judged only where a sequence starts from databases of an older version (`legacy`). */
export const UPGRADE_PROPERTY = "upgrade-keeps-the-newest";

const time = (minute) => new Date(Date.UTC(2030, 0, 1, 10, minute)).toISOString();

/** `legacy`: each machine starts as a database of an older version, whose scopes may hold several open requests. */
export function generate(table, { seed, steps, legacy = false }) {
  const random = randomOf(seed);
  const below = (count) => Math.floor(random() * count);
  const pick = (list) => list[below(list.length)];
  let labels = 0;
  // Mostly a recent request and mostly one scope: steps that miss each other test nothing.
  const label = () => `r${random() < 0.8 ? Math.max(labels - 1 - below(3), 0) : below(Math.max(labels, 1))}`;
  const scope = () => (random() < 0.75 ? "p1" : table.allProjects ? null : "p2");
  const across = () => (random() < 0.5 ? { from: "a", to: "b" } : { from: "b", to: "a" });
  const how = () => ({ strategy: random() < 0.75 ? "newer-wins" : "merge", entry: pick(ENTRIES) });
  const local = (op) => () => ({ op, on: pick(MACHINES), label: label() });
  // Both machines close one request at one time, often after each read it at another.
  const bothClose = (op, name) => MACHINES.map((on, index) => ({ op, on, label: name, ...(index > 0 && { wait: 0 }) }));
  const makers = [
    [4, () => ({ op: "create", on: pick(MACHINES), label: `r${labels++}`, scope: scope() })],
    [4, () => ({ op: "share", label: label(), ...across() })],
    [5, local("read")],
    [3, local("cancel")],
    [2, local("complete")],
    [2, () => ({ op: "timeout", on: pick(MACHINES) })],
    [2, () => bothClose(pick(["cancel", "complete"]), label())],
    [table.retries ? 2 : 0, local("retry")],
    [4, () => ({ op: "import", ...across(), ...how() })],
    [3, () => ({ op: "sync", ...across(), ...how() })],
  ];
  const weighted = makers.flatMap(([weight, make]) => Array(weight).fill(make));
  // The clock of b may be behind, so a later step can carry an earlier or the same time.
  const sequence = [{ op: "skew", minutes: pick([0, 0, 7]) }];
  const starts = () => {
    for (let count = 1 + below(5); count > 0; count -= 1) {
      const id = `r${labels++}`;
      const status = pick(table.open);
      // Few distinct minutes, so two are often asked for at one time.
      const times = { requestedAt: time(below(4)), startedAt: status === "pending" ? null : time(4 + below(50)) };
      const rest = { completedAt: null, reason: status === "failed" ? "timed out" : null, content: null };
      const row = { id, key: `key-${id}`, projectId: scope(), status, ...times, ...rest };
      // The same old request may be on both machines: an older version's import carried open ones.
      for (const on of random() < 0.4 ? MACHINES : [pick(MACHINES)]) sequence.push({ op: "old", on, label: id, row });
    }
  };
  if (legacy) starts();
  const first = sequence.length;
  // Some steps fall into the minute of the one before: two machines may act at one time.
  while (sequence.length < steps) {
    sequence.push(...[pick(weighted)()].flat().map((step) => ({ wait: pick([0, 1, 1]), ...step })));
  }
  // Both are upgraded in the end, one of them often after it was already read from.
  if (legacy) {
    for (const on of MACHINES) sequence.splice(first + below(sequence.length - first), 0, { op: "upgrade", on });
  }
  return sequence;
}

/**
 * Runs `steps` on a world: { rows(m), results(m), step(step, now), import(way, now) }, where `import` answers
 * { file, results, planned: {added, updated}, sameDigest, again() }, or undefined when the machine is not upgraded yet
 * (`checked(m)` false: it may break the contract). Returns the first breach of each broken property, by name.
 * `only` watches one and stops at it (while shrinking).
 */
export function breachesOf(table, world, steps, only) {
  const breaches = new Map();
  let clock = START;
  let skew = 0;
  const nowOf = (machine) => clock - (machine === "b" ? skew * MINUTE : 0);
  const judge = (index) => (property, detail) => {
    if (detail.length === 0 || (only !== undefined && only !== property) || breaches.has(property)) return;
    breaches.set(property, { index, step: steps[index], detail });
  };
  const change = (index, machine, run, strategy) => {
    const found = judge(index);
    const [before, had] = [world.rows(machine), world.results(machine)];
    const answer = run();
    const [after, has] = [world.rows(machine), world.results(machine)];
    found("closed-stays-closed", revived(table, before, after));
    found("results-stay", lostResults(had, has));
    found("completed-stays-completed", uncompleted(before, after, answer?.file, strategy));
    const judged = world.checked?.(machine) === false ? [] : after;
    found("one-open-per-scope", doubledScopes(table, judged));
    found("one-open-after-a-retry", doublingRetries(table, judged));
    found("published-is-completed", unpublished(table, after, has));
    found("count-is-its-results", miscounted(table, after, has));
    return { answer, before, after };
  };
  const bring = (index, way) => {
    clock += MINUTE;
    const found = judge(index);
    const { answer, before, after } = change(index, way.to, () => world.import(way, nowOf(way.to)), way.strategy);
    if (!answer) return false;
    const { file, results, planned, sameDigest, again } = answer;
    found("no-open-one-carried", carried(table, before, after));
    found("two-completed-one-by-key", misjoined(table, before, after, file, way.strategy));
    found("results-united", ununited(table, after, world.results(way.to), results));
    found("closed-content-kept", mixed(table, before, after, file));
    found("reopening-kept", undoneReopenings(table, before, after, file));
    const { added, updated, removed } = written(before, after);
    const exact = sameDigest && removed === 0 && planned.added === added && planned.updated === updated;
    found("preview-equals-writes", exact ? [] : [{ planned, added, updated, removed, sameDigest }]);
    const repeated = change(index, way.to, again);
    found("repeat-writes-nothing", same(repeated.before, repeated.after) ? [] : [written(after, repeated.after)]);
    return true;
  };
  for (const [index, step] of steps.entries()) {
    clock += (step.wait ?? 1) * MINUTE;
    if (step.op === "skew") skew = step.minutes;
    else if (step.op === "import") bring(index, step);
    else if (step.op === "sync") {
      const ways = [step, { ...step, from: step.to, to: step.from }].map((way) => bring(index, way));
      if (ways.every(Boolean)) {
        const left = unsettled(table, world.rows("a"), world.rows("b"), step.strategy);
        judge(index)(step.strategy === "merge" ? "settles-merge" : "settles-closed", left);
      }
    } else {
      if (step.op === "timeout") clock += 31 * MINUTE;
      const machine = step.on ?? step.to;
      const run = () => world.step({ ...step, holdsPlace: (row) => holdsPlace(table, row) }, nowOf(machine));
      const upgraded = world.checked?.(machine);
      const { before, after } = change(index, machine, run);
      if (step.op === "upgrade" && !upgraded) judge(index)(UPGRADE_PROPERTY, misconsolidated(table, before, after));
      if (step.op !== "share") judge(index)("local-steps-as-declared", undeclared(table, before, after));
    }
    if (only !== undefined && breaches.size > 0) break;
  }
  return breaches;
}
