// Runs one case: its scenarios against the product, against the truth, and against the wrong answers.
import assert from "node:assert/strict";
import { isMainModule } from "../../../scripts/main-module.mjs";
import { World } from "./world.mjs";

/**
 * A case is `{ issue, contract, read, truth, wrong, scenarios }`. A scenario has `steps` (or `scales`, the same history
 * at two sizes), what is asked, and the answer written by hand. `kind` "repro" is what the issue promises; "control" is
 * what must stay right, today and after the fix. `read` may say more than `expected` only by failing.
 */
function observe(each, scenario) {
  const worlds = [];
  try {
    for (const steps of scenario.scales ?? [scenario.steps]) worlds.push(build(steps, scenario.needs));
    const world = worlds.at(-1);
    const facts = world.facts();
    const answer = each.read(world, scenario.ask, worlds[0]);
    if (scenario.kind === "record") return { answer };
    const truth = (without) => each.truth(world, scenario.ask, facts, without);
    const wrong = each.wrong.map(([, make]) => make({ truth, right: truth(), ask: scenario.ask, today: answer }));
    // Last, since it writes: what the product does afterwards must be what the truth foretold.
    each.confirm?.(world, scenario.ask, scenario.expected);
    return { answer: each.judged?.(answer) ?? answer, measured: answer.measured, truth: truth(), wrong };
  } finally {
    for (const world of worlds) world.close();
  }
}

/** Ids are random: a history that `needs` a relation between them is written again until it has it. */
function build(steps, needs) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const world = World.of(steps);
    if (!needs || needs(world.facts())) return world;
    world.close();
  }
  throw new Error("No history has what the scenario needs.");
}

const differs = (actual, expected) => {
  try {
    assert.deepStrictEqual(actual, expected);
    return undefined;
  } catch (error) {
    if (error instanceof assert.AssertionError) return error;
    throw error;
  }
};

/** A scenario of kind "record" is not judged: what the product answers is only shown. `faults` are errors of the material itself: a truth that is not the hand-written answer, or a scenario that threw. */
export function runCase(each) {
  const faults = [];
  const results = [];
  for (const scenario of each.scenarios) {
    let seen;
    try {
      seen = observe(each, scenario);
    } catch (error) {
      faults.push(`${scenario.name}: ${error.stack}`);
      continue;
    }
    if (scenario.kind === "record") {
      results.push({ ...scenario, seen });
      continue;
    }
    if (differs(seen.truth, scenario.expected))
      faults.push(`${scenario.name}: the truth is ${JSON.stringify(seen.truth)}, by hand ${JSON.stringify(scenario.expected)}`);
    results.push({ ...scenario, seen, failure: differs(seen.answer, scenario.expected) });
  }
  const repros = results.filter((result) => result.kind === "repro");
  const red = repros.filter((result) => result.failure);
  const status =
    faults.length > 0 || repros.length === 0
      ? "未判定"
      : red.length === repros.length
        ? "重現"
        : red.length === 0
          ? "已不能重現"
          : "未判定";
  const wrong = each.wrong.map(([name], index) => ({
    name,
    caughtBy: results.filter((result) => result.kind !== "record" && differs(result.seen.wrong[index], result.expected)).map(({ name }) => name),
  }));
  return { status, faults, results, wrong };
}

/** `node cases/<issue>.mjs`: ends with the first failed assertion of the product, or says that all hold. */
export function startCase(meta, each) {
  if (!isMainModule(meta)) return;
  const { faults, results } = runCase(each);
  for (const fault of faults) console.error(fault);
  if (faults.length > 0) process.exitCode = 2;
  for (const { kind, name, failure, seen } of results)
    if (kind === "record") console.log(`record  ${name} ${JSON.stringify(seen.answer)}`);
    else console.log(`${failure ? "RED  " : "green"} ${kind.padEnd(7)} ${name}`);
  const first = results.find((result) => result.failure);
  if (first) throw first.failure;
  console.log(`#${each.issue}: every assertion holds.`);
}
