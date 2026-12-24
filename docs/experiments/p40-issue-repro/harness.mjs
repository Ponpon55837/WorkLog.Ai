// A case is { issue, contract, play(history), truth(history), wrong: [[name, answer(history)]], generate(random),
// scenarios: [{ name, kind, history, expected }] }. `history` is the list of facts; `truth` reads nothing but it and
// costs O(n^2) at most in its length; `play` runs it on the product. Kinds: "repro" is what the issue promises,
// "control" must be green today and after a fix, "gone" is a reported symptom the baseline no longer shows.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { performance } from "node:perf_hooks";
import { isMainModule } from "../../../scripts/main-module.mjs";

/** mulberry32: a fixed sequence for a seed. */
export function seeded(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    pick: (list) => list[Math.floor(next() * list.length)],
    several: (most, make) => Array.from({ length: 1 + Math.floor(next() * most) }, make),
  };
}

export function runCase(each) {
  const faults = [];
  const results = [];
  for (const scenario of each.scenarios) {
    try {
      const truth = each.truth(scenario.history);
      if (!isDeepStrictEqual(truth, scenario.expected))
        faults.push(`${scenario.name}: truth ${JSON.stringify(truth)}, by hand ${JSON.stringify(scenario.expected)}`);
      const answer = each.play(scenario.history);
      results.push({ ...scenario, answer, red: !isDeepStrictEqual(answer, scenario.expected) });
    } catch (error) {
      faults.push(`${scenario.name}: ${error.stack}`);
    }
  }
  const red = results.filter((result) => result.kind === "repro" && result.red).length;
  const repros = results.filter((result) => result.kind === "repro").length;
  const status = faults.length > 0 || repros === 0 ? "未判定" : red > 0 ? "重現" : "已不能重現";
  const wrong = each.wrong.map(([name, make]) => ({
    name,
    caughtBy: each.scenarios
      .filter((scenario) => !isDeepStrictEqual(make(scenario.history), scenario.expected))
      .map((scenario) => scenario.name),
  }));
  return { status, faults, results, wrong, red, repros };
}

/** Drops one step at a time while the product still differs from the truth: O(n^2) plays. */
function shortest(each, history, deadline) {
  let current = history;
  for (let index = 0; index < current.length && performance.now() < deadline;) {
    const shorter = current.toSpliced(index, 1);
    if (isDeepStrictEqual(each.play(shorter), each.truth(shorter))) index += 1;
    else [current, index] = [shorter, 0];
  }
  return current;
}

export function compareRandomly(each, seeds, deadline) {
  let asked = 0;
  let differ = 0;
  let first;
  for (let seed = 1; seed <= seeds && performance.now() < deadline; seed += 1) {
    const history = each.generate(seeded(seed));
    asked += 1;
    if (isDeepStrictEqual(each.play(history), each.truth(history))) continue;
    differ += 1;
    first ??= { seed, history };
  }
  if (first) first.history = shortest(each, first.history, deadline);
  return { asked, differ, first };
}

/** `node cases/<issue>.mjs`: ends with the first failed assertion about the product, or says that all hold. */
export function startCase(meta, each) {
  if (!isMainModule(meta)) return;
  const { faults, results } = runCase(each);
  if (faults.length > 0) {
    for (const fault of faults) console.error(fault);
    process.exit(2);
  }
  for (const { kind, name, red } of results) console.log(`${red ? "RED  " : "green"} ${kind.padEnd(7)} ${name}`);
  for (const { name, answer, expected, red } of results)
    if (red) assert.deepStrictEqual(answer, expected, `#${each.issue} ${name}`);
  console.log(`#${each.issue}: every assertion holds.`);
}
