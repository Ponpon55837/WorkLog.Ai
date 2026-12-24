// C: what a user had hidden before the upgrade, converted. The truth is what the user saw just before it: the product's
// own list says hidden or shown, and the converted state must say the same. Then the upgrade of a real 1.7.28 file, and
// what an import does to a hidden reminder. Usage: node --no-warnings run-conversion.mjs [folder of make-released.mjs]
import { copyFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { folder, load, Machine, tick } from "./world.mjs";
import { PREFIX, readReminder } from "./facts.mjs";
import { REMINDERS } from "./scenarios.mjs";
import { convert, isHidden, ROWS, WRONG_CONVERSIONS } from "./convert.mjs";

const started = performance.now();
const FRAME = "src/hive/frame.ts";
const problems = [];
const expect = (holds, text) => {
  if (!holds) problems.push(text);
};
const say = (hidden) => (hidden === undefined ? "沒有提醒" : hidden ? "隱藏" : "出現");
const conversions = { 定案: convert, ...WRONG_CONVERSIONS };
const red = Object.fromEntries(Object.keys(conversions).map((name) => [name, []]));

/** Runs every conversion on the same state; the rows are put back after each. */
function tryAll(m, key, name, truth, { before = () => undefined, after = () => undefined } = {}) {
  const says = {};
  const stored = m.db.prepare(ROWS).all();
  const restore = m.db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?");
  for (const [conversion, run] of Object.entries(conversions)) {
    before();
    run(m);
    after();
    says[conversion] = isHidden(m.db, key);
    if (says[conversion] !== truth) red[conversion].push(name);
    for (const { id, sourceRevision } of stored) restore.run(sourceRevision, id);
  }
  return says;
}

/** What happens between the hide and the upgrade: nothing, or what makes the old fingerprint differ. */
const BEFORE_UPGRADE = {
  "隱藏後沒有變": () => undefined,
  "稍後提醒，還沒到期": () => undefined,
  "稍後提醒，已到期": () => tick(8 * 24 * 60),
  "隱藏後資料變了": (m, r) => {
    if (r.kind === "knowledge") m.editRule(r.rule, { title: "Another fictional title" });
    else if (r.kind === "outstanding") m.session({ items: ["Another fictional item"] });
    else if (r.kind === "metadata") m.session({ files: null });
    else m.session({ files: [FRAME] });
  },
};
console.log("## 升級前後（真值＝升級前產品清單顯示的樣子）\n");
console.log(`| 升級前 | 提醒 | 真值 | ${Object.keys(conversions).join(" | ")} |`);
console.log(`| --- | --- | --- |${" --- |".repeat(Object.keys(conversions).length)}`);
let cells = 0;
for (const [before, change] of Object.entries(BEFORE_UPGRADE)) {
  for (const [name, setUp] of Object.entries(REMINDERS)) {
    // Nothing that happens to a project changes these three: they are their own row.
    if (before === "隱藏後資料變了" && ["決策待審", "報告請求", "補資料請求"].includes(name)) continue;
    const m = new Machine().addProject();
    const r = setUp(m);
    const key = { kind: r.kind, projectId: m.projectId, sourceId: r.sourceId };
    m.prefer(key.kind, key.sourceId, before.startsWith("稍後") ? "snooze" : "hide");
    change(m, r);
    const truth = m.item(key.kind, key.sourceId).hidden;
    const says = tryAll(m, key, `${before}／${name}`, truth);
    cells += 1;
    const texts = Object.values(says).map((value) => `${say(value)}${value === truth ? "" : " ✗"}`);
    console.log(`| ${before} | ${name} | ${say(truth)} | ${texts.join(" | ")} |`);
    m.close();
  }
}

/** Rows the product's list does not reach at the upgrade: hidden before it, so hidden when they are listed again. */
{
  const m = new Machine().addProject();
  const { kind, sourceId } = REMINDERS["Knowledge 可能過時"](m);
  const key = { kind, projectId: m.projectId, sourceId };
  m.prefer(kind, sourceId);
  const status = (value) => m.store.updateProject(m.projectId, { status: value });
  const paused = tryAll(m, key, "升級時專案暫停、之後恢復", true, {
    before: () => status("paused"),
    after: () => status("tracked"),
  });
  // 200 newer decisions push this one out of the newest 200; reviewing them brings it back.
  const pending = REMINDERS.決策待審(m);
  const decision = { kind: pending.kind, projectId: m.projectId, sourceId: pending.sourceId };
  m.prefer(pending.kind, pending.sourceId);
  for (let at = 0; at < 200; at += 20)
    m.session({ decisions: Array.from({ length: 20 }, (_, n) => `Fictional decision ${at + n}.`) });
  const listed = m.store.attention.currentRevisions(pending.kind, m.projectId);
  const wide = tryAll(m, decision, "升級時排在清單第 200 筆之後", true);
  cells += 2;
  for (const [name, reminder, says] of [
    ["升級時專案暫停、之後恢復", "Knowledge 可能過時", paused],
    ["升級時排在清單第 200 筆之後", "決策待審", wide],
  ])
    console.log(
      `| ${name} | ${reminder} | 隱藏 | ${Object.values(says)
        .map((value) => `${say(value)}${value ? "" : " ✗"}`)
        .join(" | ")} |`,
    );
  expect(listed.size === 200 && !listed.has(pending.sourceId), `第 201 筆應該不在產品的清單上（清單 ${listed.size} 筆）`);
  m.close();
}
console.log(`\n${cells} 格：${Object.entries(red).map(([name, list]) => `${name} ${list.length} 格紅`).join("、")}`);
expect(red.定案.length === 0, `換算不對：${red.定案.join("；")}`);
for (const name of Object.keys(WRONG_CONVERSIONS)) expect(red[name].length > 0, `錯的換算沒有變紅：${name}`);

/** After the conversion the new rule holds, and a second run changes nothing. */
{
  const m = new Machine().addProject();
  const { kind, sourceId } = REMINDERS["Knowledge 可能過時"](m);
  const key = { kind, projectId: m.projectId, sourceId };
  m.prefer(kind, sourceId);
  const [first, second] = [convert(m), convert(m)];
  m.session();
  const unrelated = isHidden(m.db, key);
  m.session({ files: [FRAME] });
  const related = isHidden(m.db, key);
  console.log(`\n換算一次改 ${first} 列，再跑一次改 ${second} 列；之後不相干的新紀錄：${say(unrelated)}，相關的：${say(related)}`);
  expect(first === 1 && second === 0 && unrelated === true && related === false, "換算之後的規則不對");
  m.close();
}

/** The 1.7.28 file of the repository's own tests (schema 46), whose four rows are all current. */
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "../../../tests/fixtures/time-hashes");
const openCopy = (file) => {
  const path = join(folder("released"), "work.sqlite");
  copyFileSync(file, path);
  return new Machine({ path });
};
const convertedOf = (m) => m.db.prepare(ROWS).all().map((row) => {
  const reminder = readReminder(m.db, row);
  return row.sourceRevision.startsWith(PREFIX) && row.sourceRevision === reminder?.revision;
});
const count = (list) => `${list.filter(Boolean).length}/${list.length}`;
{
  const m = openCopy(join(FIXTURES, "schema-46.sqlite"));
  convert(m);
  const kept = convertedOf(m);
  m.close();
  // The wrong order: migration 57's carrier already reads the new formula, so it finds no current row to carry.
  const { AttentionService } = await load("attention-service.js");
  const original = AttentionService.prototype.currentRevisions;
  AttentionService.prototype.currentRevisions = function (...args) {
    return new Map([...original.apply(this, args)].map(([id, revision]) => [id, `${PREFIX}${revision}`]));
  };
  const early = openCopy(join(FIXTURES, "schema-46.sqlite"));
  AttentionService.prototype.currentRevisions = original;
  convert(early);
  const lost = convertedOf(early);
  early.close();
  console.log(`\n1.7.28 的檔（schema 46）升級後換算：${count(kept)} 列仍隱藏；錯版「第 57 號搬移改用新公式」：${count(lost)} 列`);
  expect(kept.length === 4 && kept.every(Boolean), "1.7.28 的檔升級後有列沒有換算");
  expect(!lost.every(Boolean), "錯版沒有變紅：第 57 號搬移改用新公式");
}

/** The 1.7.28 export into an empty machine: the import makes every row visible, so nothing is hidden or converted. */
{
  const m = new Machine();
  m.import(JSON.parse(readFileSync(join(FIXTURES, "export.json"), "utf8")));
  const states = m.db.prepare(ROWS).all().map(({ state }) => state);
  const converted = convert(m);
  console.log(`1.7.28 的匯出檔匯入空資料庫：${states.length} 列，狀態 ${[...new Set(states)].join("、")}，換算 ${converted} 列`);
  expect(states.length === 4 && states.every((state) => state === "visible") && converted === 0, "匯入的列應該都顯示中");
  m.close();
}

/**
 * Newer-wins over a row this computer hid. The user here hid the reminder and it came back; the other computer hid it
 * in its newer state. Its hide is not this user's, so the reminder stays shown here.
 */
function importOver({ related, keepRevision, upgradedHere, convertAfter = true }) {
  const m = new Machine().addProject();
  const { kind, sourceId } = REMINDERS["Knowledge 可能過時"](m);
  const key = { kind, projectId: m.projectId, sourceId };
  m.prefer(kind, sourceId);
  // Copied after the hide, so both computers hold the same row; the copy's is visible, as an import makes it.
  const other = m.copy();
  if (upgradedHere) convert(m);
  if (related) other.session({ files: [FRAME] });
  other.prefer(kind, sourceId);
  const stored = m.db.prepare(ROWS).get();
  m.import(other.file());
  const update = m.db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?");
  if (keepRevision) update.run(stored.sourceRevision, stored.id);
  if (upgradedHere && convertAfter) convert(m);
  const hidden = upgradedHere ? isHidden(m.db, key) : m.item(kind, sourceId).hidden;
  other.close();
  m.close();
  return { hidden };
}
console.log("\n## 匯入（較新者勝）蓋過這台已隱藏的列\n");
console.log("| 匯入前後 | 真值 | 產品現在 | 升級後，照現在的匯入、不換算 | 升級後，照現在的匯入再換算 | 升級後，匯入保留本機的指紋 |\n| --- | --- | --- | --- | --- | --- |");
for (const [name, related, truth] of [
  ["另一台帶來相關的新紀錄，並在那個狀態隱藏", true, false],
  ["兩台資料相同，各自隱藏", false, true],
]) {
  const says = [
    importOver({ related }),
    importOver({ related, upgradedHere: true, convertAfter: false }),
    importOver({ related, upgradedHere: true }),
    importOver({ related, upgradedHere: true, keepRevision: true }),
  ];
  const mark = ({ hidden }) => `${say(hidden)}${hidden === truth ? "" : " ✗"}`;
  console.log(`| ${name} | ${say(truth)} | ${says.map(mark).join(" | ")} |`);
  expect(says[3].hidden === truth, `匯入保留本機指紋仍不對：${name}`);
  if (related) expect(says[0].hidden !== truth && says[2].hidden !== truth, "預期現在的匯入會把它藏起來");
  else expect(says[1].hidden !== truth, "預期不換算會讓它又出現");
}

/**
 * Files the released 1.7.36 wrote, when given: what its list said before the upgrade is the truth, with one exception.
 * The upgrade closes an open report request as failed (`legacy_open_request`) and asks for a new one, which nobody saw.
 */
const [released] = process.argv.slice(2);
if (released) {
  const { files } = JSON.parse(readFileSync(join(released, "truth.json"), "utf8"));
  console.log("\n## 1.7.36 寫的檔，升級並換算\n\n| 升級前 | 提醒 | 1.7.36 的清單 | 真值 | 換算後 |\n| --- | --- | --- | --- | --- |");
  let wrong = 0;
  for (const { file, before, name, key, hidden, now } of files) {
    const m = openCopy(join(released, file));
    convert(m);
    const after = isHidden(m.db, key, Date.parse(now));
    const truth = name === "報告請求" ? false : hidden;
    if (after !== truth) wrong += 1;
    console.log(`| ${before} | ${name} | ${say(hidden)} | ${say(truth)} | ${say(after)}${after === truth ? "" : " ✗"} |`);
    m.close();
  }
  console.log(`\n${files.length} 個檔，${wrong} 個與真值不同`);
  expect(wrong === 0, "1.7.36 的檔升級後與真值不同");
}
console.log(`\n（時間 ${((performance.now() - started) / 1000).toFixed(1)} 秒，Node ${process.version}；只供參考）`);
for (const problem of problems) console.log(`✗ ${problem}`);
console.log(problems.length === 0 ? "通過：與登記的結果相同" : `失敗：${problems.length} 項`);
process.exitCode = problems.length === 0 ? 0 : 1;
