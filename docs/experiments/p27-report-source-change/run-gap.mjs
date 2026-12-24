// A: the gap on the built product, read through its own HTTP API. B wrote a report; A had corrected a source before that
// and the correction arrives after it. Then the same situation with one thing different, where there is no gap.
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RULES } from "./rules.mjs";
import { check, finish, table } from "./report.mjs";
import { SETUP } from "./scenarios.mjs";
import { ROOT, World } from "./world.mjs";

const { createApiHandler } = await import(pathToFileURL(join(ROOT, "apps/server/dist/server.js")).href);

const EDIT = ["edit", "s1", "summary", "The check failed after all."];
const READ = [
  ["B", 0, "start", "r"],
  ["B", 5, "save", "r"],
];

/** `before` runs, the API is asked, `after` runs, the API is asked again. */
async function observe(before, after) {
  const world = new World();
  const { store, db } = world.computer("B");
  const server = createServer(createApiHandler(store));
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  const get = async (path) => {
    const response = await globalThis.fetch(`http://127.0.0.1:${server.address().port}/api/${path}`);
    if (![200, 404].includes(response.status)) throw new Error(`GET ${path}: ${response.status}`);
    return { status: response.status, body: await response.json() };
  };
  const read = async () => {
    const summary = `reports/summaries/${world.id("report:r")}`;
    return {
      summary: await get(`reports/summaries?projectId=${world.projectId}`),
      presentation: await get(`${summary}/presentation`),
      export: await get(`${summary}/presentation/export?revision=0&locale=zh-TW`),
      session: await get(`sessions/${world.id("s1")}`),
    };
  };
  try {
    world.run([...SETUP, ...before]);
    const first = await read();
    world.run(after);
    const second = await read();
    const question = world.question("B", "r");
    const at = question.sources.indexOf("s1");
    const times = db.prepare("SELECT content_updated_at AS t FROM sessions WHERE id = ?").get(world.id("s1"));
    const start = db.prepare("SELECT started_at AS t FROM report_synthesis_requests").get();
    return {
      first,
      second,
      t: times.t,
      T: start.t,
      imported: world.imported?.updates.sessions ?? 0,
      changed: world.history.changed("B", "r", "s1"),
      answers: Object.fromEntries(
        Object.entries(RULES).map(([name, { flag }]) => [name, [...flag(question).values()][at]]),
      ),
    };
  } finally {
    await new Promise((closed) => server.close(closed));
    world.close();
  }
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const reportUnmoved = ({ first, second }) =>
  ["summary", "presentation", "export"].every((name) => same(first[name], second[name]));
/** The gap: what the source says is not what the report was given, the API says nothing, and neither would t ≥ T. */
const isGap = (seen) => seen.changed && reportUnmoved(seen) && seen.answers["1 time"] === "same";

const arriving = [["A", -60, ...EDIT], ["A", -50, "export", "f"], ...READ];
const gap = await observe(arriving, [["B", 60, "import", "f"]]);
const summaryOf = ({ session }) => session.body.session.summary;
console.log(`T（started_at）            ${gap.T}`);
console.log(`t(s1)（content_updated_at） ${gap.t}，匯入後`);
console.log(`匯入更新的 Session 筆數     ${gap.imported}`);
console.log(`GET /api/sessions/:id      summary：${summaryOf(gap.first)} → ${summaryOf(gap.second)}`);
for (const [name, path] of [
  ["summary", "GET /api/reports/summaries"],
  ["presentation", "GET …/presentation"],
  ["export", "GET …/presentation/export"],
])
  console.log(
    `${path}：匯入前後 ${gap.first[name].status} → ${gap.second[name].status}，內容${same(gap.first[name], gap.second[name]) ? "一字不差" : "不同"}`,
  );
console.log(`報告 API 回的欄位：${Object.keys(gap.second.summary.body.summaries[0]).join(", ")}`);
console.log(`呈現 API 回的欄位：${Object.keys(gap.second.presentation.body).join(", ")}\n`);

check(
  "每個 API 都答得出來",
  Object.values(gap.second).every(({ status }) => status === 200),
);
check("缺口重現", isGap(gap));
check("來源的內容確實換了", summaryOf(gap.first) !== summaryOf(gap.second));
check("t(s1) < T", gap.t < gap.T);

console.log("\n## 只差一件事的對照\n");
const voided = await observe(
  [["A", -60, "void", "s1"], ["A", -50, "export", "f"], ...READ],
  [["B", 60, "import", "f"]],
);
const controls = {
  "T 後才在 A 改": await observe([...READ, ["A", 30, ...EDIT], ["A", 40, "export", "f"]], [["B", 60, "import", "f"]]),
  報告之前就匯入: await observe(
    [["A", -60, ...EDIT], ["A", -50, "export", "f"], ["B", -40, "import", "f"], ...READ],
    [],
  ),
  "匯入用「合併」策略（較新的內容不套用）": await observe(arriving, [["B", 60, "import", "f", "merge"]]),
};
table(
  ["情況", "內容不同", "報告 API 不變", "t ≥ T", "content_seq > R", "是缺口"],
  Object.entries({ "T 前改、T 後匯入": gap, "T 前作廢、T 後匯入": voided, ...controls }).map(([name, seen]) => [
    name,
    seen.changed ? "是" : "否",
    reportUnmoved(seen) ? "是" : "否",
    seen.answers["1 time"],
    seen.answers["2c content_seq"],
    isGap(seen) ? "是" : "否",
  ]),
);
for (const [name, seen] of Object.entries(controls)) check(`錯版變紅「${name}」`, !isGap(seen));
console.log(
  `作廢由匯入帶來時，呈現 API：${voided.first.presentation.status} → ${voided.second.presentation.status} ${JSON.stringify(voided.second.presentation.body)}；報告 API：${voided.second.summary.status}`,
);
check("作廢由匯入帶來時，t ≥ T 也不提示", voided.changed && voided.answers["1 time"] === "same");
finish();
