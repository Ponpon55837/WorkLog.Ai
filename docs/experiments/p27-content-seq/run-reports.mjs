// A.5: the 30 report situations on the copy with the column, against the truth derived from the history alone. Adapted
// from docs/experiments/p27-report-source-change/run-candidates.mjs at 81663446aba2d3f872d041a05bdcfabf3c58ad40.
import { forget, RULES, WRONG } from "./report-rules.mjs";
import { check, finish, judge, table } from "./report.mjs";
import { SCENARIOS, stepsOf } from "./report-scenarios.mjs";
import { World } from "./report-world.mjs";

const SIGN = { changed: "提示", same: "—", unknown: "不知道" };

function play(scenario, options = {}) {
  const world = new World({ clocks: scenario.clocks, ...options });
  try {
    world.run(stepsOf(scenario));
    const question = world.question("B", "r");
    if (question.sources.length !== 3)
      throw new Error(`${scenario.id}: the report read ${question.sources.length} sources`);
    const truth = question.sources.map((source) => world.history.changed("B", "r", source));
    const decided = question.sources.map((source) => world.history.touched("B", "r", source));
    const answers = (rules) =>
      Object.fromEntries(Object.entries(rules).map(([name, { flag }]) => [name, [...flag(question).values()]]));
    return { question, truth, decided, rules: answers(RULES), wrong: answers(WRONG) };
  } finally {
    world.close();
  }
}

const played = SCENARIOS.map((scenario) => ({ scenario, ...play(scenario) }));
for (const { scenario, question, truth } of played) {
  const derived = question.sources.filter((_, index) => truth[index]);
  check(`${scenario.id} 真值與手寫一致`, derived.join() === scenario.changed.join(), `[${derived}]`);
}

console.log("\n## 情境全表\n\n每格：這條規則對 s1 的回答；※ 誤報，✗ 漏報（對三個來源一起判，括號是出錯的來源數）。\n");
const names = Object.keys(RULES);
table(
  ["情境", "內容真的不同", ...names],
  played.map(({ scenario, truth, rules }) => [
    `${scenario.id} ${scenario.title}`,
    truth.some(Boolean) ? "是" : "否",
    ...names.map((name) => {
      const { alarm, miss } = judge(rules[name], truth);
      return `${SIGN[rules[name][0]]}${alarm ? ` ※(${alarm})` : ""}${miss ? ` ✗(${miss})` : ""}`;
    }),
  ]),
);

const totals = (key, target) =>
  Object.fromEntries(
    Object.keys(played[0][key]).map((name) => {
      const each = played.map((one) => judge(one[key][name], one[target]));
      const sum = (kind) => each.reduce((total, count) => total + count[kind], 0);
      const where = (kind) => played.filter((_, index) => each[index][kind] > 0).map(({ scenario }) => scenario.id);
      return [
        name,
        {
          alarm: sum("alarm"),
          miss: sum("miss"),
          unknown: sum("unknown"),
          alarms: where("alarm"),
          misses: where("miss"),
        },
      ];
    }),
  );
const against = totals("rules", "truth");
const decided = totals("rules", "decided");
console.log(`## 次數（${played.length} 個情境 × 3 個來源 = ${played.length * 3} 次判斷）\n`);
table(
  ["規則", "公式", "誤報", "漏報", "不知道", "誤報的情境", "漏報的情境", "對已定案的行為：誤報／漏報"],
  names.map((name) => {
    const { alarm, miss, unknown, alarms, misses } = against[name];
    return [
      name,
      RULES[name].text,
      alarm,
      miss,
      unknown,
      alarms.join(" ") || "—",
      misses.join(" ") || "—",
      `${decided[name].alarm}／${decided[name].miss}`,
    ];
  }),
);

check("2c 沒有漏報", against["2c content_seq"].miss === 0);
check("2c 對已定案的行為沒有誤報也沒有漏報", decided["2c content_seq"].alarm + decided["2c content_seq"].miss === 0);
check("3 沒有誤報也沒有漏報", against["3 fingerprint"].alarm + against["3 fingerprint"].miss === 0);
check(
  "2c 的誤報只有已定案要提示的三種（改回、作廢再還原、讀到之前改）",
  against["2c content_seq"].alarms.join(" ") === "04 07 15",
);
check("1 漏掉 T 前改 T 後匯入", against["1 time"].misses.includes("02a"));

console.log("\n## 錯版\n");
const wrong = totals("wrong", "truth");
for (const [name, { misses, alarms }] of Object.entries(wrong)) {
  const base = against[name.split(":")[0]];
  const more = [
    ...misses.filter((id) => !base.misses.includes(id)),
    ...alarms.filter((id) => !base.alarms.includes(id)),
  ];
  check(`錯版變紅「${name}」`, more.length > 0, `多錯的情境 ${more.join(" ")}`);
}
// A stamp that forgets a column is wrong wherever only that column changed.
for (const [column, id] of [
  ["verification_json", "02b"],
  ["changed_files_json", "02c"],
  ["voided_at", "08"],
  ["summary", "02a"],
]) {
  // A list of files is stored in two columns: the files, and what became of each.
  const wrongStamp = forget(column === "changed_files_json" ? [column, "changed_file_changes_json"] : [column]);
  const { truth, rules } = play(
    SCENARIOS.find((each) => each.id === id),
    { wrongStamp },
  );
  check(`錯版變紅「2c content_seq: 忘了 ${column}」`, judge(rules["2c content_seq"], truth).miss > 0, `情境 ${id}`);
}
{
  const wrongStamp = (condition) => `${condition} OR NEW.updated_at IS NOT OLD.updated_at`;
  const { decided: target, rules } = play(
    SCENARIOS.find((each) => each.id === "05a"),
    { wrongStamp },
  );
  check(
    "錯版變紅「2c content_seq: 把 updated_at 當內容」",
    judge(rules["2c content_seq"], target).alarm > 0,
    "情境 05a",
  );
}
finish();
