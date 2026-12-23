// Seeded sequences of steps on two machines, the checks after every step, and automatic shrinking. The model and the
// product run the same steps. A step names a request by the label its `create` gave it and does nothing when there is
// none, so any subsequence is a valid sequence and shrinking needs no replay of preconditions.
import {
  carried,
  doubledScopes,
  misjoined,
  misplaced,
  revived,
  uncompleted,
  unsettled,
  wroteNothing,
} from "./truth.mjs";

const MACHINES = ["a", "b"];
const SCOPES = ["p1", "p2", null];
const STRATEGIES = ["merge", "newer-wins"];
export const ENTRIES = ["bundle", "stream"];
const START = Date.UTC(2030, 0, 1, 12);
const MINUTE = 60_000;

/** mulberry32: a 32-bit seed gives the whole sequence. */
export function randomOf(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `legacy`: each machine starts as a database of an older version, whose scopes may hold several open requests. */
export function generate({ seed, steps, legacy }) {
  const random = randomOf(seed);
  const below = (count) => Math.floor(random() * count);
  const pick = (list) => list[below(list.length)];
  let labels = 0;
  // Mostly a recent request and mostly one scope: steps that miss each other test nothing.
  const label = () => `r${random() < 0.8 ? Math.max(labels - 1 - below(3), 0) : below(Math.max(labels, 1))}`;
  const scope = () => (random() < 0.5 ? null : pick(SCOPES));
  const across = () => {
    const from = pick(MACHINES);
    return { from, to: from === "a" ? "b" : "a" };
  };
  const how = () => ({ strategy: random() < 0.7 ? "newer-wins" : "merge", entry: pick(ENTRIES) });
  const makers = [
    [4, () => ({ op: "create", on: pick(MACHINES), label: `r${labels++}`, scope: scope() })],
    [1, () => ({ op: "resend", on: pick(MACHINES), label: label(), scope: scope() })],
    [4, () => ({ op: "share", label: label(), ...across() })],
    [4, () => ({ op: "read", on: pick(MACHINES), label: label() })],
    [3, () => ({ op: "cancel", on: pick(MACHINES), label: label() })],
    [2, () => ({ op: "complete", on: pick(MACHINES), label: label() })],
    [1, () => ({ op: "timeout", on: pick(MACHINES) })],
    [4, () => ({ op: "import", ...across(), ...how() })],
    [3, () => ({ op: "sync", ...across(), ...how() })],
  ];
  const weighted = makers.flatMap(([weight, make]) => Array(weight).fill(make));
  const sequence = [{ op: "skew", minutes: pick([0, 0, 7]) }];
  if (legacy) {
    for (const on of ["a", "b"]) {
      for (let count = below(5); count > 0; count -= 1) {
        const request = { label: `r${labels++}`, scope: scope(), asked: below(50), read: pick([null, below(50)]) };
        // The same old request may be on both machines: an older version's import carried open ones.
        for (const machine of random() < 0.4 ? MACHINES : [on]) sequence.push({ op: "old", on: machine, ...request });
      }
    }
    sequence.push({ op: "upgrade", on: pick(MACHINES) });
  }
  while (sequence.length < steps) sequence.push(pick(weighted)());
  // Every machine is upgraded in the end, one of them often after it was already read from.
  if (legacy) for (const on of MACHINES) sequence.splice(3 + below(sequence.length - 3), 0, { op: "upgrade", on });
  return sequence;
}

/**
 * Runs `steps` on a world: { rows(m), checked(m), step(step, now), import(way, now) }, where `import` returns the same
 * import again (it answers whether it changed anything), or undefined when it did not run.
 * Returns the first breach of each broken property, by name. `only` watches one and stops at it (while shrinking).
 */
export function breachesOf(world, steps, only) {
  let clock = START;
  let skew = 0;
  const watch = (name) => only === undefined || only === name;
  const nowOf = (machine) => clock - (machine === "b" ? skew * MINUTE : 0);
  const breaches = new Map();
  const found = (property, index, detail) => {
    if (watch(property) && !breaches.has(property)) breaches.set(property, { index, step: steps[index], detail });
  };
  // `way`: the import this step makes, whose file holds the rows of the other machine.
  const settle = (index, change, way) => {
    const before = Object.fromEntries(MACHINES.map((machine) => [machine, world.rows(machine)]));
    const file = way ? before[way.from] : [];
    const result = change();
    for (const machine of MACHINES) {
      const after = world.rows(machine);
      const doubled = world.checked(machine) ? doubledScopes(after) : [];
      if (doubled.length > 0) found("one-open-per-scope", index, { machine, scopes: doubled });
      const back = revived(before[machine], after);
      if (back.length > 0) found("closed-stays-closed", index, { machine, ids: back });
      const copies = result && machine === way?.to ? [file, way.strategy] : [];
      const lost = uncompleted(before[machine], after, ...copies);
      if (lost.length > 0) found("completed-stays-completed", index, { machine, ids: lost });
      const mixed = copies.length > 0 ? misjoined(before[machine], after, ...copies) : [];
      if (mixed.length > 0) found("two-completed-one-by-key", index, { machine, ids: mixed });
      const wrong = steps[index].op === "upgrade" ? misplaced(before[machine], after) : [];
      if (wrong.length > 0) found("upgrade-keeps-the-newest", index, { machine, scopes: wrong });
    }
    return result;
  };
  for (const [index, step] of steps.entries()) {
    clock += MINUTE;
    if (step.op === "skew") {
      skew = step.minutes;
    } else if (step.op === "import" || step.op === "sync") {
      const ways = step.op === "sync" ? [step, { ...step, from: step.to, to: step.from }] : [step];
      const done = ways.map((way) => {
        clock += MINUTE;
        const held = world.rows(way.to);
        const again = settle(index, () => world.import(way, nowOf(way.to)), way);
        if (!again) return false;
        const brought = carried(held, world.rows(way.to));
        if (brought.length > 0) found("no-open-one-carried", index, { machine: way.to, ids: brought });
        const before = world.rows(way.to);
        const changed = settle(index, again);
        if (changed || !wroteNothing(before, world.rows(way.to))) found("repeat-writes-nothing", index, way);
        return true;
      });
      if (step.op === "sync" && done.every(Boolean)) {
        const left = unsettled(world.rows("a"), world.rows("b"), step.strategy);
        if (left.length > 0) found(`settles-${step.strategy}`, index, { ids: left });
      }
    } else {
      if (step.op === "timeout") clock += 31 * MINUTE;
      settle(index, () => world.step(step, nowOf(step.on ?? step.to)));
    }
    if (only !== undefined && breaches.size > 0) break;
  }
  return breaches;
}

export const PROPERTIES = [
  "one-open-per-scope",
  "closed-stays-closed",
  "completed-stays-completed",
  "two-completed-one-by-key",
  "no-open-one-carried",
  "repeat-writes-nothing",
  ...STRATEGIES.map((strategy) => `settles-${strategy}`),
];

/** Delta debugging to a 1-minimal sequence: dropping any one step loses the breach. `fails` replays a candidate. */
export function shrink(steps, fails) {
  let kept = steps;
  for (let size = Math.ceil(kept.length / 2); size >= 1;) {
    let dropped = false;
    for (let at = 0; at < kept.length;) {
      const candidate = [...kept.slice(0, at), ...kept.slice(at + size)];
      if (candidate.length < kept.length && fails(candidate)) {
        kept = candidate;
        dropped = true;
      } else at += size;
    }
    if (size === 1 && !dropped) break;
    size = size === 1 ? 1 : Math.ceil(size / 2);
  }
  return kept;
}

export const show = (steps) => steps.map((step) => `    ${JSON.stringify(step)}`).join("\n");
