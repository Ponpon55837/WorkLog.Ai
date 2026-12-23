// Runs one sequence against one driver, checking after every step, and shortens it when it fails.
import { parseArgs } from "node:util";
import { PAGE_SIZES, firstDifference, printSequence, queriesOf, shrink } from "./check.mjs";
import { PROJECTS, RANGES, changes, random, world } from "./generator.mjs";

const THREW = "threw: ";

/** A `transaction` step is several steps the projection sees as one change. */
export function applyStep(driver, step, order) {
  return driver.apply(step.type === "transaction" ? step.steps : [step], order);
}

/** Now and then joins two or three neighbouring steps into one transaction. */
export function grouped(rng, steps) {
  const groups = [];
  for (let index = 0; index < steps.length;) {
    const size = rng.chance(0.3) ? 2 + rng.below(2) : 1;
    const part = steps.slice(index, index + size);
    groups.push(part.length === 1 ? part[0] : { type: "transaction", steps: part });
    index += size;
  }
  return groups;
}

export function sequence(seed, { sessions, count, hubLinks }) {
  const rng = random(seed);
  const start = world(rng, { sessions, hubLinks });
  return { start, steps: grouped(rng, changes(rng, start, count, { hub: hubLinks > 0 })) };
}

/** The first failure of the driver's present state, over every query. */
export function check(driver, { sizes = PAGE_SIZES, streams = false, tally, nodes } = {}) {
  const facts = driver.facts();
  const projects = PROJECTS.filter((name) => !driver.projectId || driver.projectId(name) !== undefined);
  const asked = nodes ?? facts.sessions.map((session) => session.id);
  return firstDifference(
    driver,
    facts,
    queriesOf(facts, { nodes: asked, projects, ranges: RANGES, streams }),
    sizes,
    tally,
  );
}

/** Applies the world, then each step with a check after it. Returns the failing prefix, or undefined. */
export function firstFailure(driver, { start, steps }, options = {}) {
  for (const step of start) applyStep(driver, step, options.order);
  for (const [index, step] of steps.entries()) {
    options.stage?.(`step ${index + 1}/${steps.length} ${JSON.stringify(step).slice(0, 200)}`);
    const sizes = options.rotate ? [PAGE_SIZES[index % PAGE_SIZES.length]] : PAGE_SIZES;
    let message;
    try {
      const accepted = applyStep(driver, step, options.order);
      options.onStep?.(step, accepted, driver);
      message = check(driver, { ...options, sizes });
    } catch (error) {
      message = `${THREW}${error.message}`;
    }
    if (message !== undefined) return { message, steps: [...start, ...steps.slice(0, index + 1)] };
  }
  return undefined;
}

/** The message of the state a sequence ends in, on a new driver; undefined when it is right. */
export function finalFailure(open, steps, options = {}) {
  const driver = open();
  try {
    for (const step of steps) applyStep(driver, step, options.order);
    return check(driver, options);
  } catch (error) {
    return `${THREW}${error.message}`;
  } finally {
    driver.close();
  }
}

/** The report of a failure with its shortened sequence. A wrong answer is not shortened into a thrown error. */
export function explain(open, failure, options = {}, budget = 600) {
  const threw = failure.message.startsWith(THREW);
  const fails = (steps) => {
    const message = finalFailure(open, steps, options);
    return message?.startsWith(THREW) === threw ? message : undefined;
  };
  if (fails(failure.steps) === undefined)
    return { steps: failure.steps, text: `${failure.message}\n  (not repeated by the end state alone)` };
  const { steps, runs, complete } = shrink(failure.steps, fails, budget);
  return {
    steps,
    text: `${fails(steps)}\n${complete ? "shortest" : "shortened, limit reached,"} sequence (${failure.steps.length} steps before, ${steps.length} after, ${runs} runs):\n${printSequence(steps)}`,
  };
}

/** `--seed N` replays one seed; otherwise the script's own seeds run. */
export function seedsOf(defaults) {
  const { seed } = parseArgs({ options: { seed: { type: "string" } } }).values;
  if (seed === undefined) return defaults;
  if (!/^\d+$/.test(seed)) throw new Error(`--seed takes a whole number: ${seed}`);
  return [Number(seed)];
}
