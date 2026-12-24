// A and B: every scenario on the product as it is and on the prototype, against the truth of scenarios.mjs; then every
// wrong version of a rule, which must turn at least one cell red. Usage: node --no-warnings run-scenarios.mjs
import { performance } from "node:perf_hooks";
import process from "node:process";
import { Machine, tick } from "./world.mjs";
import { readReminder, RULES } from "./facts.mjs";
import { legacyRevision, movedParts, pointerOf } from "./legacy.mjs";
import { EVENTS, REMINDERS } from "./scenarios.mjs";
import { DISPUTED, VARIANTS, WRONG } from "./rules.mjs";

const started = performance.now();
const problems = [];
const expect = (holds, text) => {
  if (!holds) problems.push(text);
};

/** One world per cell: the reminder is hidden, the event happens, and each formula is read before and after. */
function cell(name, event, formulas) {
  const m = new Machine().addProject();
  const r = { ...REMINDERS[name](m), name };
  const key = { kind: r.kind, projectId: m.projectId, sourceId: r.sourceId };
  const verify = () => {
    const item = m.item(key.kind, key.sourceId);
    const pointer = pointerOf(m.db, key);
    const same = item ? pointer && legacyRevision(pointer) === item.sourceRevision : pointer === undefined;
    expect(same, `凍結的舊公式與產品不同：${name}／${event.name}`);
    return { item, pointer };
  };
  const read = () => formulas.map((rules) => readReminder(m.db, key, rules));
  m.prefer(key.kind, key.sourceId);
  const before = verify();
  const was = read();
  event.run(m, r);
  const after = verify();
  const is = read();
  m.close();
  const product = !after.item ? "gone" : after.item.hidden ? "hidden" : "shown";
  const moved = after.pointer ? movedParts(before.pointer, after.pointer) : [];
  const prototypes = is.map((now, at) =>
    now
      ? { state: now.revision === was[at].revision ? "hidden" : "shown", n: now.undetermined - was[at].undetermined }
      : { state: "gone", n: 0 },
  );
  return { product, moved, prototypes };
}

const right = (got, truth) => got.state === truth.state && (truth.n === undefined || got.n === truth.n);
const text = ({ state, n }) =>
  `${{ hidden: "隱藏", shown: "出現", gone: "消失" }[state]}${n > 0 ? `，${n} 筆無法判定` : ""}`;

const alternatives = { ...VARIANTS, ...WRONG };
const names = Object.keys(alternatives);
const formulas = [RULES, ...names.map((name) => ({ ...RULES, ...alternatives[name] }))];
const red = Object.fromEntries(["定案", ...names].map((name) => [name, []]));
let cells = 0;
let productWrong = 0;
console.log("| 情境 | 提醒 | 真值 | 產品現在 | 舊指紋動了哪些欄位 | 新指紋（定案） |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const event of EVENTS) {
  for (const [name, truth] of Object.entries(event.truth)) {
    cells += 1;
    const { product, moved, prototypes } = cell(name, event, formulas);
    ["定案", ...names].forEach((formula, at) => {
      if (!right(prototypes[at], truth)) red[formula].push(`${event.name}／${name}`);
    });
    const productRight = product === truth.state;
    if (!productRight) productWrong += 1;
    const [decided] = prototypes;
    const mark = (holds) => (holds ? "" : " ✗");
    console.log(
      `| ${event.name} | ${name} | ${text(truth)} | ${text({ state: product })}${mark(productRight)} | ${moved.join("、") || "—"} | ${text(decided)}${mark(right(decided, truth))} |`,
    );
  }
}
console.log(`\n${cells} 格：產品現在 ${productWrong} 格與真值不同；定案的公式 ${red.定案.length} 格與真值不同。`);
expect(
  JSON.stringify(red.定案) === JSON.stringify(DISPUTED),
  `定案公式的紅格與登記的待裁定清單不同：${JSON.stringify(red.定案)}`,
);
console.log(`待裁定（定案的公式與 #725 驗收字面不同）：${red.定案.join("；")}`);
for (const name of Object.keys(VARIANTS))
  console.log(`替代公式「${name}」：${red[name].length} 格與真值不同${red[name].length ? `（${red[name].join("；")}）` : ""}`);
expect(red[Object.keys(VARIANTS).at(-1)].length === 0, "替代公式合用仍有紅格");

console.log("\n| 錯版 | 比定案多紅的格 |\n| --- | --- |");
for (const name of Object.keys(WRONG)) {
  const more = red[name].filter((entry) => !red.定案.includes(entry));
  console.log(`| ${name} | ${more.length}：${more.slice(0, 3).join("；")}${more.length > 3 ? "…" : ""} |`);
  expect(more.length > 0, `錯版沒有變紅：${name}`);
}

/** The same facts on another computer that imported everything give the same revision. An open request stays home. */
console.log("\n換電腦匯入後，同一份事實的指紋：");
const together = { ...RULES, ...VARIANTS.三個都改 };
for (const name of Object.keys(REMINDERS)) {
  const m = new Machine().addProject();
  const r = REMINDERS[name](m);
  const key = { kind: r.kind, projectId: m.projectId, sourceId: r.sourceId };
  const other = m.copy();
  const same = (rules) => {
    const [here, there] = [m, other].map(({ db }) => readReminder(db, key, rules));
    return there ? here.revision === there.revision : undefined;
  };
  const says = { true: "相同", false: "不同", undefined: "（另一台沒有這個提醒）" };
  const [decided, closed] = [same(RULES), same(together)];
  console.log(`- ${name}：定案${says[decided]}，三個都改${says[closed]}`);
  expect(closed !== false, `換電腦後指紋不同：${name}`);
  expect((decided === false) === (name === "知識頁 來源要核對"), `定案公式換電腦的結果與登記的不同：${name}`);
  expect((decided === undefined) === ["synthesis", "backfill"].includes(r.kind), `另一台有沒有提醒與預期不同：${name}`);
  m.close();
  other.close();
}

/** Snoozed: hidden until it expires, then shown, and an unrelated record does not end it early. */
{
  const m = new Machine().addProject();
  const { kind, sourceId } = REMINDERS["Knowledge 可能過時"](m);
  const key = { kind, projectId: m.projectId, sourceId };
  const { revision } = readReminder(m.db, key);
  const until = Date.now() + 7 * 24 * 60 * 60_000;
  const isShown = () => readReminder(m.db, key).revision !== revision || until <= Date.now();
  m.session();
  const early = isShown();
  tick(7 * 24 * 60);
  const late = isShown();
  console.log(`\n稍後提醒：不相干的新紀錄後${early ? "出現" : "仍隱藏"}；到期後${late ? "出現" : "仍隱藏"}`);
  expect(!early && late, "稍後提醒的到期不對");
  m.close();
}
console.log(`\n（時間 ${((performance.now() - started) / 1000).toFixed(1)} 秒，Node ${process.version}；只供參考）`);
for (const problem of problems) console.log(`✗ ${problem}`);
console.log(problems.length === 0 ? "通過：與登記的結果相同" : `失敗：${problems.length} 項`);
process.exitCode = problems.length === 0 ? 0 : 1;
