// C: the 109 cells of p30-reminder-facts and the cells it did not have, on the product as it is and on the copy whose
// fingerprints hold whole sets of ids; then every wrong version, which must turn a cell red.
// Usage: node --no-warnings run-reminders.mjs
import { load } from "./copy.mjs";
import { check, finish, table } from "./report.mjs";
import { Machine, restart, VARIANT } from "./machine.mjs";
import { ATTENTION_FACTS, DECIDED, EXTRA, useDatabase, WRONG } from "./reminder-extra.mjs";
import { EVENTS, REMINDERS } from "./reminder-scenarios.mjs";

const NAMES = Object.keys(WRONG);
const cells = [
  ...EVENTS.flatMap((event) =>
    Object.entries(event.truth).map(([name, truth]) => ({
      group: event.name,
      name,
      truth,
      setup: REMINDERS[name],
      run: event.run,
    })),
  ),
  ...EXTRA,
];
const old = await load("base");

/** What a person sees after the event, and what every wrong version would have shown in the same database. */
function outcome(cell, storage, versions = []) {
  restart();
  const m = new Machine({ storage }).addProject();
  useDatabase(m.db);
  const r = { ...cell.setup(m), name: cell.name };
  const revisions = () =>
    versions.map((name) => {
      Object.assign(ATTENTION_FACTS, DECIDED, WRONG[name]);
      const item = m.item(r.kind, r.sourceId);
      Object.assign(ATTENTION_FACTS, DECIDED);
      return item?.sourceRevision;
    });
  if (!cell.show) m.prefer(r.kind, r.sourceId);
  const was = revisions();
  cell.run(m, r);
  const item = m.item(r.kind, r.sourceId);
  const state = !item ? "gone" : item.hidden ? "hidden" : "shown";
  const wrong = revisions().map((now, at) =>
    now === undefined ? "gone" : now === was[at] && !cell.show ? "hidden" : "shown",
  );
  m.close();
  return { state, wrong };
}

const SAYS = { hidden: "隱藏", shown: "出現", gone: "消失" };
const red = { 現況: [], 新指紋: [], ...Object.fromEntries(NAMES.map((name) => [name, []])) };
const rows = cells.map((cell) => {
  const label = `${cell.group}／${cell.name}`;
  const now = outcome(cell, old).state;
  const { state, wrong } = outcome(cell, undefined, NAMES);
  const mark = (name, said) => {
    if (said !== cell.truth.state) red[name].push(label);
    return `${SAYS[said]}${said === cell.truth.state ? "" : " ✗"}`;
  };
  NAMES.forEach((name, at) => mark(name, wrong[at]));
  return [
    cell.group,
    cell.name,
    SAYS[cell.truth.state],
    mark("現況", now),
    `${mark("新指紋", state)}${cell.disputed ? "（待裁定）" : ""}`,
  ];
});
const before = cells.length - EXTRA.length;
console.log(`副本 ${VARIANT}；前 ${before} 格取自 p30-reminder-facts，後 ${EXTRA.length} 格是新的\n`);
table(["情境", "提醒", "真值", "現況", "新指紋（全部 id）"], rows);
const labels = cells.map((cell) => `${cell.group}／${cell.name}`);
const old109 = new Set(labels.slice(0, before));
const count = (name, among) => red[name].filter((label) => old109.has(label) === among).length;
console.log(
  `現況：前 ${before} 格 ${count("現況", true)} 格不對，新的 ${EXTRA.length} 格 ${count("現況", false)} 格不對。`,
);
console.log(
  `新指紋：前 ${before} 格 ${count("新指紋", true)} 格不對，新的 ${EXTRA.length} 格 ${count("新指紋", false)} 格不對。\n`,
);
check(
  `前 ${before} 格全部和真值相同`,
  count("新指紋", true) === 0,
  red.新指紋.filter((label) => old109.has(label)).join("；"),
);
const disputed = cells.filter((cell) => cell.disputed).map((cell) => `${cell.group}／${cell.name}`);
check(
  `新的 ${EXTRA.length} 格裡，不對的正好是登記待裁定的 ${disputed.length} 格（證據變少也會重新出現；來源再改一次不會）`,
  JSON.stringify(red.新指紋.filter((label) => !old109.has(label))) === JSON.stringify(disputed),
  red.新指紋.join("；"),
);
for (const name of NAMES) {
  const more = red[name].filter((label) => !red.新指紋.includes(label));
  check(`錯版變紅「${name}」`, more.length > 0, `${more.length} 格，例如 ${more[0]}`);
}

/** The same facts give the same fingerprint on another computer that imported everything; an open request stays home. */
const moved = Object.keys(REMINDERS).filter((name) => {
  restart();
  const m = new Machine().addProject();
  const { kind, sourceId } = REMINDERS[name](m);
  const other = m.copy();
  const [here, there] = [m, other].map((machine) => machine.item(kind, sourceId)?.sourceRevision);
  m.close();
  other.close();
  return there !== undefined && there !== here;
});
check("換一台電腦匯入後，每一種提醒的指紋都和原來的相同", moved.length === 0, moved.join("、"));
finish();
