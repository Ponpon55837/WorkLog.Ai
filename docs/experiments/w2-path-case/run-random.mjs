// node docs/experiments/w2-path-case/run-random.mjs [--from 0] [--count 40] [--today]
// --today: the product as built instead of the design; only the spellings of `exact` may then be missing.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";
import { firstDifference } from "./histories.mjs";
import { DESIGN, readerWith } from "./prototype.mjs";

const { values } = parseArgs({ args: process.argv.slice(2), options: { from: { type: "string", default: "0" }, count: { type: "string", default: "40" }, today: { type: "boolean", default: false } } });
const seeds = Array.from({ length: Number(values.count) }, (_, index) => Number(values.from) + index);
const Reader = await readerWith(values.today ? [] : DESIGN);
if (values.today) Reader.exactTells = false;
assert.equal(firstDifference(Reader, seeds), undefined);
console.log(`${values.today ? "today" : "design"}: 6 written cases and ${seeds.length} random histories from seed ${values.from}: no difference`);
