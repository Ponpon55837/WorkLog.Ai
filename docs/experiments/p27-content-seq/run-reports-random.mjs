// A.5, beyond the hand-written table (adapted from docs/experiments/p27-report-source-change/run-random.mjs at
// 81663446aba2d3f872d041a05bdcfabf3c58ad40): random histories on two computers with clocks that are wrong, then every rule against
// the truth on each computer that holds the report. The first miss of the current rule is cut down to its smallest history.
import { isDeepStrictEqual, parseArgs } from "node:util";
import { forget, RULES } from "./report-rules.mjs";
import { check, finish, judge, table } from "./report.mjs";
import { World } from "./report-world.mjs";

const { values } = parseArgs({
  options: { seed: { type: "string", default: "27" }, count: { type: "string", default: "120" } },
});
const DAY = 24 * 60;
const SOURCES = ["s1", "s2", "s3"];

/** mulberry32: a seeded sequence, so a seed replays. */
function randomFrom(seed) {
  let state = seed >>> 0;
  return (size) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * size);
  };
}

function makeHistory(seed) {
  const pick = randomFrom(seed);
  const of = (list) => list[pick(list.length)];
  // The clocks are wrong by up to a day; what is set up lies far enough back for any of them.
  const clocks = { A: of([0, 0, DAY, -DAY, 7, -7]), B: 0 };
  const steps = [
    ...SOURCES.map((source, index) => ["A", -3 * DAY + index, "create", source]),
    ["A", -3 * DAY + 10, "export", "f0"],
    ["B", -3 * DAY + 20, "import", "f0"],
  ];
  const voided = { A: new Set(), B: new Set() };
  let files = 1;
  const something = (at) => {
    const on = of(["A", "B"]);
    const source = of(SOURCES);
    const kind = pick(12);
    // B's clock is set back for one write, now and then.
    const when = on === "B" && pick(10) === 0 ? at - DAY : at;
    if (kind < 4) {
      const [field, texts] = of([
        ["summary", ["One.", "Two.", `Summary ${source}.`]],
        ["verification", ["failed", "passed"]],
        ["files", [["src/x.ts"], [`src/${source}.ts`]]],
        ["outcomes", [["Changed."], [`Outcome ${source}.`]]],
      ]);
      return [on, when, "edit", source, field, of(texts)];
    }
    if (kind === 4) return [on, when, "link", source, SOURCES[(SOURCES.indexOf(source) + 1) % 3]];
    if (kind === 5) return [on, when, "evidence", source];
    if (kind === 6)
      return [on, when, voided[on].delete(source) || (voided[on].add(source), false) ? "restore" : "void", source];
    if (kind < 9) return [on, at, "export", `f${(files += 1) - 1}`];
    return [on, at, "import", `f${pick(files)}`];
  };
  for (let index = 0; index < 9; index += 1) steps.push(something(-1000 + index * 100 + pick(90) + pick(1000) / 1000));
  steps.push(["B", 0, "start", "r"], ["B", 0.001, "save", "r"]);
  for (let index = 0; index < 9; index += 1) steps.push(something(10 + index * 100 + pick(90) + pick(1000) / 1000));
  return { clocks, steps };
}

/** Runs what can be run: a step the state does not allow (void a void one, a file nobody exported) is left out. */
function play({ clocks, steps, wrongStamp }) {
  const world = new World({ clocks, wrongStamp });
  const done = [];
  try {
    for (const step of steps) {
      const [on, , operation, source] = step;
      const held = world.history.sources(on);
      const live = (name) => held.has(name) && !held.get(name).content.voided;
      if (["edit", "evidence", "void"].includes(operation) && !live(source)) continue;
      if (operation === "edit" && isDeepStrictEqual(held.get(source).content[step[4]], step[5])) continue;
      if (operation === "link" && !(live(source) && live(step[4]))) continue;
      if (operation === "restore" && (!held.has(source) || live(source))) continue;
      if (operation === "import" && !world.history.hasFile(source)) continue;
      if (operation === "start" && !SOURCES.some(live)) break;
      world.run([step]);
      done.push(step);
    }
    const judged = ["A", "B"]
      .filter((name) => world.holds(name, "r"))
      .map((name) => {
        const question = world.question(name, "r");
        const target = (kind) => question.sources.map((source) => world.history[kind](name, "r", source));
        const answers = Object.fromEntries(
          Object.entries(RULES).map(([rule, { flag }]) => [rule, [...flag(question).values()]]),
        );
        return { name, changed: target("changed"), touched: target("touched"), answers };
      });
    return { done, judged };
  } finally {
    world.close();
  }
}

const totals = Object.fromEntries(
  Object.keys(RULES).map((name) => [name, { alarm: 0, miss: 0, unknown: 0, decidedAlarm: 0, decidedMiss: 0 }]),
);
let judgements = 0;
let steps = 0;
let changed = 0;
let firstMiss;
const count = Number(values.count);
for (let index = 0; index < count; index += 1) {
  const history = makeHistory(Number(values.seed) * 1000 + index);
  const { done, judged } = play(history);
  steps += done.length;
  for (const one of judged) {
    judgements += one.changed.length;
    changed += one.changed.filter(Boolean).length;
    for (const [rule, answers] of Object.entries(one.answers)) {
      const plain = judge(answers, one.changed);
      const decided = judge(answers, one.touched);
      for (const kind of ["alarm", "miss", "unknown"]) totals[rule][kind] += plain[kind];
      totals[rule].decidedAlarm += decided.alarm;
      totals[rule].decidedMiss += decided.miss;
      if (rule === "1 time" && plain.miss > 0) firstMiss ??= { ...history, steps: done };
    }
  }
}

console.log(
  `${count} 段隨機歷史（種子 ${values.seed}），${steps} 步，${judgements} 次判斷，其中 ${changed} 次內容真的不同\n`,
);
table(
  ["規則", "誤報", "漏報", "不知道", "對已定案的行為：誤報／漏報"],
  Object.entries(totals).map(([rule, each]) => [
    rule,
    each.alarm,
    each.miss,
    each.unknown,
    `${each.decidedAlarm}／${each.decidedMiss}`,
  ]),
);
check("2c 沒有漏報", totals["2c content_seq"].miss === 0);
check("2c 就是已定案的行為", totals["2c content_seq"].decidedAlarm + totals["2c content_seq"].decidedMiss === 0);
check("3 沒有誤報也沒有漏報", totals["3 fingerprint"].alarm + totals["3 fingerprint"].miss === 0);
check("1 會漏報", totals["1 time"].miss > 0);

const misses = (history, rule) => play(history).judged.some((one) => judge(one.answers[rule], one.changed).miss > 0);

/** Leaves out one step at a time while the rule still misses, until no step can go. */
function shrink(history, rule) {
  let smallest = history;
  for (let index = smallest.steps.length - 1; index >= 0; index -= 1) {
    const candidate = { ...smallest, steps: smallest.steps.filter((_, at) => at !== index) };
    try {
      if (misses(candidate, rule)) smallest = candidate;
    } catch {
      // A step the rest depends on.
    }
  }
  return smallest;
}
const smallest = shrink(firstMiss, "1 time");
console.log(`\n「1 time」漏報的最小歷史（A 的時鐘 ${smallest.clocks.A} 分，T = 第 0 分）：`);
for (const step of smallest.steps) console.log(`  ${JSON.stringify(step)}`);

// The same histories must also find a wrong stamp.
const wrongStamp = forget(["work_summary_json"]);
let found = -1;
for (let index = 0; index < count && found < 0; index += 1)
  if (misses({ ...makeHistory(Number(values.seed) * 1000 + index), wrongStamp }, "2c content_seq")) found = index;
check("錯版變紅「2c content_seq: 忘了 work_summary_json」", found >= 0, `第 ${found} 段歷史`);
finish();
