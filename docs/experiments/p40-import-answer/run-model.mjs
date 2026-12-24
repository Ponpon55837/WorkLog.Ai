// The model of the design to a depth the product cannot be enumerated to, and every shortest fault replayed on the product.
//   node run-model.mjs            (about a minute)      node run-model.mjs deep   (the largest depths, some minutes)
import { flag, lib } from "./lab.mjs";
import { makeModel } from "./model.mjs";
import { replay } from "./replay.mjs";
import { RULES } from "./rule.mjs";

const { check, finish } = lib;
const deep = process.argv[2] === "deep";
const LINE = { "O<N": ["00", "10", "01"], "O<N<R": ["000", "001", "010", "100"], "O<N, O<M": ["000", "100", "010", "001", "011"] };
const more = { choices: false, late: [] };
const SEARCHES = [
  ["O<N", 2, deep ? 12 : 9, more, true], ["O<N", 2, deep ? 9 : 7, { choices: "mixed", late: [] }, true], ["O<N<R", 2, deep ? 9 : 7, more, true], ["O<N<R", 2, deep ? 7 : 5, { choices: "mixed", late: [] }, true],
  ["O<N", 3, 6, more, true], ["O<N<R", 3, deep ? 6 : 5, more, true],
  ["O<N", 3, 7, more, false], ["O<N, O<M", 2, 5, more, false],
];
console.log("given   | chain      | computers | choices | steps | states  | faults, and a shortest one");
const found = [];
for (const [shape, count, depth, options, quiet] of SEARCHES)
  for (const given of ["answer", "freed", "flag"]) {
    if (given !== "answer" && options.choices) continue;
    const reach = given === "answer" ? depth : Math.min(depth, 7);
    const { states, faults } = makeModel({ shape, count, given, ...options }).search(LINE[shape], reach);
    console.log(`${given.padEnd(7)} | ${shape.padEnd(10)} | ${count} | ${options.choices || "none"} | ${reach} | ${states} | ${JSON.stringify(faults)}`);
    for (const [fault, { first }] of Object.entries(faults)) found.push({ shape, count, given, fault, first });
    if (given === "answer") check(`${shape}, ${count} computers, ${reach} steps: ${quiet ? "no fault" : "the design still has a fault"}`, (Object.keys(faults).length === 0) === quiet);
    if (given === "freed" && shape === "O<N" && count === 2) check("wrong version, caught: only the freed row", Object.keys(faults).length > 0);
  }
console.log("\non the product (h: held by the rule):");
const WRONG = { answer: undefined, freed: "only the freed row", flag: "no other row" };
for (const { shape, count, given, fault, first } of found) {
  flag.start(RULES.answer, WRONG[given], "own");
  const answer = replay(shape, count, "answer", first);
  console.log(`  ${given}, ${count} computers: ${first} | ${answer.before} -> ${answer.after}, listed ${answer.listed}: ${answer.fault}`);
  check(`the product does what the model says: ${fault}`, answer.fault === fault);
}
console.log("\nthe two histories the design does not cover, under each rule:");
const LEFT = [["O<N", 3, "00 A+O B+N A>C A-O B>A B-N C>B"], ["O<N, O<M", 2, "1-- A+N A+M A>B A-N B-M"], ["O<N, O<M", 2, "1-- A+N B+M A>B B>A A-N B-M"]];
for (const [shape, count, text] of LEFT)
  for (const rule of ["none", "flag", "causes", "answer"]) {
    flag.start(RULES[rule], undefined, "own");
    const answer = replay(shape, count, rule, text);
    console.log(`  ${text} | ${rule}: ${answer.before} -> ${answer.after}, listed ${answer.listed}, lost ${answer.silent}+${answer.later}: ${answer.fault}`);
    if (rule === "answer") check("still there under the design", answer.fault === "none left");
  }
finish();
