// Formula two on the product: histories in the model's words, replayed with the tool of `../p40-import-answer/`.
//   node run-replay.mjs
import "./product.mjs";

const { flag, lib } = await import("../p40-import-answer/lab.mjs");
const { replay } = await import("../p40-import-answer/replay.mjs");
const { RULES } = await import("../p40-import-answer/rule.mjs");
const { check, finish } = lib;
const S = "O<N, O<M";
// [shape, computers, history, must be listed]
const HISTORIES = [
  [S, 2, "1-- A+N B+M A>B B>A A-N B-M", true],
  ["O<N", 3, "00 A+O B+N A>C A-O B>A B-N C>B", true],
  [S, 2, "011 A-N B-M", true],
  ["O<N", 2, "00 A+O B+N A>B B>A A-N BxO", true], // both answered the held row, each the other way
  ["O<N", 2, "00 A+O B+N B>A B-N A>B AxO", true],
  ["O<N", 3, "00 A+O B+N B>A A>C AxO C-N", true],
  ["O<N<R", 2, "000 A+O B+R A>B B>A A-R BxO", true],
  [S, 3, "011 A-N B-M A>C B>C", true], // through a third computer
  [S, 2, "011 A-N A>B B-M B>A", false], // one after the other
  ["O<N", 2, "01 A-N A>B", false],
  ["O<N", 3, "01 A-N A>B C>B B>C", false], // an old file afterwards
];
for (const [shape, count, text, wanted] of HISTORIES)
  for (const rule of ["answer", "answer + formula", "formula"]) {
    flag.start(RULES[rule], undefined, "own");
    const got = replay(shape, count, rule, text);
    console.log(`  ${text} | ${rule}: ${got.before} -> ${got.after}, by the formula ${got.groups}, listed ${got.listed}, lost ${got.silent}+${got.later}`);
    if (rule !== "answer") check(wanted ? "told" : "nothing listed", wanted ? got.listed > 0 && got.fault === undefined : got.listed === 0 && got.fault === undefined, got.fault);
  }
console.log("--- wrong versions");
for (const [wrong, [shape, count, text, wanted]] of [["only here", HISTORIES[9]], ["only the file", [S, 2, "011 A-N A-M B>A", false]], ["not compared with before", HISTORIES[9]], ["a straight line", HISTORIES[0]]]) {
  flag.start(RULES.formula, undefined, "own");
  const right = replay(shape, count, "formula", text);
  globalThis.groups.wrong = wrong;
  const got = replay(shape, count, "formula", text);
  globalThis.groups.wrong = undefined;
  console.log(`  ${wrong}: ${text}: listed ${got.listed}, the formula ${right.listed}`);
  check(`caught: ${wrong}`, right.listed > 0 === wanted && got.listed > 0 !== wanted);
}
finish();
