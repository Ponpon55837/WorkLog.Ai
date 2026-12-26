// Formula two in the model.  node run-groups.mjs found|wrong|linear|compare|same      node run-groups.mjs deep 1..6
import { histories, makeModel, together } from "./world.mjs";

let bad = 0;
const check = (name, holds, detail = "") => {
  if (!holds) bad += 1;
  console.log(`${holds ? "ok " : "BAD"} ${name}${holds || !detail ? "" : `\n      ${detail}`}`);
};
const [part, at] = process.argv.slice(2);
const SIBLINGS = "O<N, O<M";
const zero = (sum) => sum["none left, screens"] + sum["none left, last words"] + sum.apart + sum.endless === 0;
const show = (sum) => JSON.stringify({ ...sum, first: undefined });
/** One history, word by word: what every import listed, then all take all. */
function run({ shape, count, ...options }, text) {
  const [start, ...words] = text.split(" ");
  const { edits, take, settle, shown } = makeModel({ shape, count, late: [...start].flatMap((each, i) => (each === "-" ? [i] : [])), ...options });
  let state = Array.from({ length: count }, () => [...start].map((each) => (each === "-" ? null : [Number(each), 1, ...Array(count - 1).fill(0)])));
  let asked = 0;
  for (const word of words) {
    const file = /^([ABC])>([ABC])$/.exec(word)?.slice(1).map((each) => "ABC".indexOf(each));
    if (file) {
      const one = take(state[file[1]], state[file[0]], file[1]);
      asked += one.asked.length;
      state = state.with(file[1], one.after);
    } else {
      const m = "ABC".indexOf(word[0]);
      const found = edits(state[m], m).find(([name]) => name.slice(1) === word.slice(2) && (name === word.slice(1) || "-x".includes(word[1]) === "-x".includes(name[0])));
      state = state.with(m, found[1]);
    }
  }
  const view = (each) => each.map((rows) => rows.map((_, i) => (rows[i] ? Number(shown(rows, i)) : "-")).join("")).join(" ");
  const end = settle(state);
  return { state, end: end.state, line: `${view(state)} -> ${view(end.state)}, still listed at the end ${end.listed}, listed by an import ${asked + end.asked}`, asked: asked + end.asked, listed: end.listed };
}
const TWO = [[{ shape: SIBLINGS, count: 2 }, "1-- A+N B+M A>B B>A A-N B-M"], [{ shape: "O<N", count: 3 }, "00 A+O B+N A>C A-O B>A B-N C>B"]];
const DESIGNS = {
  "answer (before)": { given: "answer", group: "off" },
  "answer + formula": { given: "answer" },
  "formula alone": { given: "flag" },
  "one root, held": { given: "one root, held", group: "off" },
  "one root": { given: "one root", group: "off" },
};

if (part === "found") {
  for (const [world, text] of TWO)
    for (const [name, design] of Object.entries(DESIGNS)) {
      const { line, asked, listed } = run({ ...world, ...design }, text);
      console.log(`  ${text} | ${name}: ${line}`);
      if (name.includes("formula")) check("listed", asked > 0);
      if (name.includes("before")) check("the counterexample is there: listed 0", asked + listed === 0);
    }
} else if (part === "deep") {
  const RUNS = [
    [{ shape: "O<N", count: 2, start: "00", depth: 12 }], [{ shape: "O<N", count: 3, start: "00", depth: 8 }], [{ shape: "O<N<R", count: 2, start: "000", depth: 10 }],
    [{ shape: SIBLINGS, count: 2, start: "1--", depth: 10 }],
    [{ shape: SIBLINGS, count: 3, start: "011", depth: 7 }, { shape: "O<N<R, O<M", count: 2, start: "0000", depth: 8 }],
    [{ shape: "O<N", count: 2, start: "00", depth: 12, given: "answer" }, { shape: "O<N", count: 3, start: "00", depth: 7, given: "answer" }, { shape: SIBLINGS, count: 2, start: "1--", depth: 8, given: "answer" }],
  ];
  for (const each of RUNS[at - 1]) {
    const sum = histories({ given: "flag", limit: 3_000_000, ...each });
    console.log(`${JSON.stringify(each)}\n    ${show(sum)}`);
    for (const [what, text] of Object.entries(sum.first)) console.log(`    first ${what}: ${text}`);
    check("exhaustive; none left and apart unlisted 0, the same file lists nothing twice, a pick ends alike with a version", sum.complete && zero(sum) && sum.lists > 0 && sum["listed again by the same file"] + sum["picked, and not the same everywhere"] + sum["picked, and none left"] === 0);
    if (each.count === 2) check("two computers: nobody is asked the same again after the pick", sum["picked, and asked again"] === 0);
  }
} else if (part === "linear") {
  for (const each of [{ shape: "O<N", count: 2, start: "00", depth: 14 }, { shape: "O<N", count: 3, start: "00", depth: 9 }, { shape: SIBLINGS, count: 2, start: "1--", depth: 11 }, { shape: "O<N<R", count: 2, start: "000", depth: 11 }]) {
    const sum = histories({ ...each, given: "flag", linear: true, limit: 2_000_000 });
    check(`one computer after the other, ${JSON.stringify(each)}: ${sum.states} states, listed ${sum.lists}`, sum.complete && sum.lists === 0, sum.first.lists);
  }
} else if (part === "wrong") {
  const more = (group, linear) => [{ shape: "O<N", count: 3, start: "00", depth: 7 }, { shape: SIBLINGS, count: 2, start: "011", depth: 7 }].map((each) => histories({ ...each, given: "flag", group, linear }));
  for (const group of ["on", "off", "only here", "only the file", "not compared with before", "a straight line"]) {
    const [free, line] = [more(group, false), more(group, true)];
    const reds = [["none left, unlisted", free, (sum) => sum["none left, screens"] + sum["none left, last words"], "none left, last words"], ["listed though one after the other", line, (sum) => sum.lists, "lists"], ["the same file lists it again", free, (sum) => sum["listed again by the same file"], "listed again by the same file"]]
      .map(([name, sums, read, key]) => [name, sums.reduce((n, sum) => n + read(sum), 0), sums.map((sum) => sum.first[key]).filter(Boolean).sort((x, y) => x.length - y.length)[0]]).filter(([, n]) => n > 0);
    console.log(`${group}: ${reds.map(([name, n, text]) => `${name} ${n} (${text})`).join("; ") || "nothing red"}`);
    check(group === "on" ? "the formula: nothing red" : `caught: ${group}`, (reds.length === 0) === (group === "on"));
  }
} else if (part === "compare") {
  const worlds = [{ shape: "O<N", count: 2, start: "00", depth: 6 }, { shape: SIBLINGS, count: 2, start: "011", depth: 5 }, { shape: SIBLINGS, count: 2, start: "1--", depth: 5 }, { shape: "O<N", count: 3, start: "00", depth: 5 }];
  for (const world of worlds) {
    const sums = Object.fromEntries(Object.keys(DESIGNS).map((name) => [name, { histories: 0, asked: 0, linear: 0, missed: 0, more: 0 }]));
    let base;
    together({ ...world, designs: DESIGNS }, (name, words, linear, { asks, noneLeft }) => {
      const sum = sums[name];
      if (name === "answer (before)") base = asks;
      sum.histories += 1;
      if (asks) sum.asked += 1;
      if (asks && linear) sum.linear += 1;
      if (asks && linear) sum.firstLinear ??= words.join(" ");
      if (noneLeft && !asks) { sum.missed += 1; sum.first ??= words.join(" "); }
      if (asks && !base) { sum.more += 1; sum.firstMore ??= words.join(" "); }
    });
    console.log(JSON.stringify(world));
    for (const [name, sum] of Object.entries(sums)) console.log(`    ${name.padEnd(17)} ${JSON.stringify(sum)}`);
    check("the formula, with and without the answer step: nothing missed, nothing asked one after the other", [sums["formula alone"], sums["answer + formula"]].every(({ missed, linear }) => missed + linear === 0));
  }
} else if (part === "same") {
  // Both end with N and M archived, each by one computer. In one the second person saw that nothing was left.
  const meant = run({ shape: SIBLINGS, count: 2, given: "flag" }, "011 A-N A>B B-M B>A");
  const apart = run({ shape: SIBLINGS, count: 2, given: "flag" }, "011 A-N B-M A>B B>A");
  console.log(`  one after the other: ${JSON.stringify(meant.state)} listed ${meant.asked}\n  at the same time:    ${JSON.stringify(apart.state)} listed ${apart.asked}`);
  check("rows and versions are the same afterwards, one was listed and the other not: no later reading of the rows can bring the question back", JSON.stringify(meant.state) === JSON.stringify(apart.state) && meant.asked === 0 && apart.asked > 0);
} else throw new Error("found, wrong, linear, compare, same or deep 1..6");
process.exitCode = bad ? 1 : 0;
