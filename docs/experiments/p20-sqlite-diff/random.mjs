import { ABILITIES } from "./contract.mjs";
import { driverOf, flagsOf, runIn } from "./harness.mjs";
import { createDriver, FAULTS } from "./reference-driver.mjs";

// node random.mjs [--seeds=N] [--seed=N] [--driver=path] [--fault=name]     seeded sequences at slice sizes 1, 2, 3 and 7
// node random.mjs --faults                                  every wrong version must be found by some sequence
const SIZES = [1, 2, 3, 7];
const STEPS = 40;
const MAX_ROWS = 3;
// U+FF5E sorts before U+1F600 by UTF-8 bytes and after it by UTF-16 units.
const OWNERS = ["a", "b", "c", "d", "e", "f", "\u{ff5e}", "\u{1f600}"];
const GROUPS = ["g", "h"];
const LABELS = ["X", "Y", null];
const PATHS = ["p", "./p", "q/r", "q//r", "q\\r", "s", "\u{ff5e}", "\u{1f600}"];
const COST_ONLY = new Set(["invalid-is-free", "group-scan"]);

/** mulberry32 */
function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, below: (count) => Math.floor(next() * count), pick: (list) => list[Math.floor(next() * list.length)] };
}

function change(rng) {
  const kind = rng.next();
  if (kind < 0.25) return { group: rng.pick(GROUPS), label: rng.pick(LABELS) };
  const source = rng.pick(OWNERS);
  if (kind < 0.35) return { source, removed: true };
  const items = Array.from({ length: rng.below(6) }, () => ({ path: rng.pick(PATHS), value: 1 + rng.below(2) }));
  return { source, group: rng.pick(GROUPS), voided: rng.next() < 0.15, items };
}

const leftover = (rng) =>
  rng.next() < 0.3
    ? { owner: rng.pick(OWNERS), marker: rng.pick(GROUPS) }
    : { owner: rng.pick(OWNERS), path: "gone", value: 1, label: "X" };

/** Fact transactions, slices and rebuilds in any order; the first two make sure there is something to walk over. */
function sequence(seed) {
  const rng = random(seed);
  const several = (limit, make) => Array.from({ length: 1 + rng.below(limit) }, () => make(rng));
  const steps = [
    { write: GROUPS.map((group) => ({ group, label: "X" })) },
    { write: OWNERS.map((source) => ({ source, group: rng.pick(GROUPS), voided: false, items: [{ path: "p", value: 1 }] })) },
  ];
  while (steps.length < STEPS) {
    const kind = rng.next();
    if (kind < 0.65) steps.push({ slice: true });
    else if (kind < 0.93) steps.push({ write: several(3, change) });
    else steps.push({ rebuild: rng.next() < 0.5 ? several(2, leftover) : [] });
  }
  return steps;
}

function play(driver, units, steps) {
  return runIn(driver, { units, maxRows: MAX_ROWS }, (world) => {
    for (const step of steps) {
      if (step.write) world.write(...step.write);
      else if (step.rebuild) world.worker.startRebuild(step.rebuild);
      else world.step();
    }
    world.settle();
  });
}

/** Drops steps, then single changes of a transaction, while the same property stays broken, until nothing drops. */
function shrink(driver, units, steps, code) {
  const fails = (candidate) => play(driver, units, candidate).code === code;
  let best = steps;
  for (let index = best.length - 1; index >= 0; index -= 1) {
    const without = best.toSpliced(index, 1);
    if (fails(without)) best = without;
  }
  for (const [index, step] of best.entries())
    for (let at = (step.write?.length ?? 0) - 1; at >= 0 && best[index].write.length > 1; at -= 1) {
      const without = best.with(index, { write: best[index].write.toSpliced(at, 1) });
      if (fails(without)) best = without;
    }
  const size = (list) => list.reduce((sum, step) => sum + (step.write?.length ?? 1), 0);
  return size(best) < size(steps) ? shrink(driver, units, best, code) : best;
}

/** The first failure over the seeds, or undefined. */
function search(driver, seeds) {
  for (const seed of seeds)
    for (const units of SIZES) {
      const steps = sequence(seed);
      const { status, code } = play(driver, units, steps);
      if (status === "fail") return { seed, units, code, steps: shrink(driver, units, steps, code) };
    }
  return undefined;
}

function report(driver, { seed, units, steps }) {
  console.log(`  seed ${seed}, slice size ${units}: ${play(driver, units, steps).detail}`);
  for (const step of steps) console.log(`    ${JSON.stringify(step)}`);
}

const flags = flagsOf();
const count = Number(flags.get("seeds") ?? 200);
const seeds = flags.has("seed") ? [Number(flags.get("seed"))] : Array.from({ length: count }, (_, index) => index + 1);
if (flags.has("faults")) {
  const missed = [];
  for (const fault of Object.keys(FAULTS).filter((name) => !COST_ONLY.has(name))) {
    const driver = createDriver({ fault });
    const found = search(driver, seeds);
    console.log(`${found ? "RED   " : "MISSED"} ${fault}`);
    if (found) report(driver, found);
    else missed.push(fault);
  }
  process.exitCode = missed.length > 0 ? 1 : 0;
} else {
  const driver = await driverOf(flags);
  const missing = Object.values(ABILITIES).filter((ability) => !driver.abilities.has(ability));
  const found = missing.length === 0 ? search(driver, seeds) : undefined;
  if (missing.length > 0) console.log(`UNCOVERED: driver lacks ${missing.join(", ")}`);
  else if (found) report(driver, found);
  else
    console.log(
      `${seeds.length} seeds (${seeds[0]}..${seeds.at(-1)}) of ${STEPS} steps at slice sizes ${SIZES.join(", ")}: no broken property`,
    );
  process.exitCode = found ? 1 : missing.length > 0 ? 2 : 0;
}
