import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "./compare.mjs";
import { largest } from "./formulas.mjs";
import { SCHEMES } from "./schemes.mjs";
import { replay, STEPS } from "./totals.mjs";
import { STATES } from "./world.mjs";

const seeds = Array.from({ length: 3000 }, (_, at) => at + 1);
const totals = compare(SCHEMES, seeds);
const of = (kind) => Object.keys(SCHEMES).filter((name) => SCHEMES[name].kind === kind);

test("a right scheme never says what is not so, and both computers answer alike", () => {
  for (const name of of("right")) assert.deepEqual([totals[name].wrongHistories, totals[name].apart], [0, 0], name);
});

test("every wrong scheme is caught", () => {
  for (const name of of("wrong")) assert.ok(totals[name].wrongHistories > 0, name);
});

test("nothing left is done, one part is itself, and an open part is never hidden", () => {
  const all = Object.values(STATES).filter((state) => state !== STATES.rule);
  assert.equal(largest([]), STATES.done);
  for (const state of all) {
    assert.equal(largest([state]), state);
    assert.equal(largest([state, STATES.open]), STATES.open);
  }
  assert.equal(largest([...Array(100_000).fill(STATES.done), STATES.unknown]), STATES.unknown);
});

test("the totals: the half still owed shows from the first day until it is done", () => {
  assert.deepEqual(replay("建議方案", STEPS), [STATES.open, STATES.open, STATES.rule]);
});
