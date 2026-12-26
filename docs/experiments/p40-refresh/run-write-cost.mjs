// 一次寫入（產品的服務呼叫，不是單一句 SQL）做了多少事：executions、rows、bytes、vmSteps、毫秒。
// WHOLE_COST_DIR=<資料夾> [WHOLE_PRODUCT=<建好的產品>] node run-write-cost.mjs <S|M|L> <名稱> [whole]
// 不給 whole：WHOLE_PRODUCT 那份產品原樣（補丁或基準）；給了：整體原型。資料庫是 scale-<級>.sqlite 的複本。
// 這個資料夾裡沒有時就由這次的產品產生，所以第一次要跑基準（新產品做的檔案，基準開不起來）；別和 run-cost.mjs 共用資料夾。
// 每種寫入先暖身一次，再各量 9 次：計數取中位數，毫秒另外不掛計數器再量 9 次取中位數（刪專案只有一次）。
import { performance } from "node:perf_hooks";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { StatementSync } from "node:sqlite";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [tier = "S", name = "base", whole] = process.argv.slice(2);
const RUNS = 9;
if (whole !== "whole") process.env.WHOLE_TODAY = "1";
const ROOT =
  whole === "whole"
    ? (await import("./lab.mjs")).ROOT
    : (process.env.WHOLE_PRODUCT ?? (await import("./lab.mjs")).ROOT);
const { WorkIntelligenceStore } = await import(pathToFileURL(join(ROOT, "packages/storage/dist/index.js")).href);
const { finalize } = await import("./operations.mjs");
const folder = process.env.WHOLE_COST_DIR;
const file = join(folder, `write-${name}-${tier}.sqlite`);
for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
const source = join(folder, `scale-${tier}.sqlite`);
if (!existsSync(source)) {
  const { generateScaleDatabase } = await import(
    pathToFileURL(join(ROOT, "packages/storage/bench/lib/synthetic-scale.mjs")).href
  );
  const made = await generateScaleDatabase({ tier, directory: folder, repositoryRoot: ROOT });
  made.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  made.store.close();
}
copyFileSync(source, file);
const store = new WorkIntelligenceStore(file);
if (whole === "whole") (await import("./rules.mjs")).install(store.db);

let tally;
const size = (value) => (value === undefined ? 0 : JSON.stringify(value).length);
const real = {};
for (const method of ["run", "get", "all", "iterate"]) {
  real[method] = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    if (!tally) return real[method].apply(this, args);
    const from = this.stat("vmStep");
    const out = real[method].apply(this, args);
    const value = method === "iterate" ? [...out] : out;
    tally.executions += 1;
    tally.vmSteps += this.stat("vmStep") - from;
    const rows = method === "run" ? [] : method === "get" ? (value === undefined ? [] : [value]) : value;
    tally.rows += rows.length;
    tally.bytes += rows.reduce((sum, row) => sum + size(row), 0);
    return method === "iterate" ? value.values() : value;
  };
}
const db = store.db;
const at = (sql, ...values) => db.prepare(sql).all(...values);
const biggest = at(
  "SELECT p.id, p.name, p.root_path AS root FROM projects p JOIN sessions s ON s.project_id = p.id GROUP BY p.id ORDER BY count(*) DESC LIMIT 1",
)[0];
for (const { id } of at("SELECT id FROM projects")) store.updateProject(id, { status: "tracked" });
const sessions = at(
  "SELECT id FROM sessions WHERE voided_at IS NULL AND project_id = ? ORDER BY id LIMIT 40",
  biggest.id,
);
const decisions = at(
  "SELECT id, project_id AS project FROM session_decisions WHERE retired_at IS NULL AND review_status = 'pending' ORDER BY id LIMIT 40",
);
const roots = new Map(at("SELECT id, root_path AS root FROM projects").map(({ id, root }) => [id, root]));
const ok = (result) => {
  if (!result || /not_found|conflict|refused|rejected|stale|required/.test(result.outcome ?? ""))
    throw new Error(JSON.stringify(result).slice(0, 300));
};
const WRITES = {
  改標題: (n) => ok(store.updateSessionTitle({ sessionId: sessions[n].id, title: `Changed title ${n}` })),
  複查決策: (n) =>
    ok(
      store.reviewSessionDecision({
        projectRoot: roots.get(decisions[n].project),
        decisionId: decisions[n].id,
        reviewStatus: "confirmed",
        reason: `Reviewed ${n}.`,
      }),
    ),
  存檔: (n) => ok(finalize(store, biggest.root, `write-cost-${n}`)),
};
const median = (list) => [...list].sort((x, y) => x - y)[Math.floor(list.length / 2)];
const say = (write, t, ms) =>
  console.log(
    `${tier} ${name} | ${write} | ${t.executions} | ${t.rows} | ${t.bytes} | ${t.vmSteps} | ${ms.toFixed(1)}`,
  );
const counted = (run) => {
  tally = { executions: 0, rows: 0, bytes: 0, vmSteps: 0 };
  try {
    run();
    return tally;
  } finally {
    tally = undefined;
  }
};
for (const [write, run] of Object.entries(WRITES)) {
  let n = 0;
  run(n++);
  const counts = Array.from({ length: RUNS }, () => counted(() => run(n++)));
  const times = Array.from({ length: RUNS }, () => {
    const from = performance.now();
    run(n++);
    return performance.now() - from;
  });
  const each = Object.fromEntries(Object.keys(counts[0]).map((key) => [key, median(counts.map((c) => c[key]))]));
  say(write, each, median(times));
}
const from = performance.now();
const gone = counted(() => ok(store.deleteProject(biggest.id, biggest.name)));
say("刪專案", gone, performance.now() - from);
store.close();
for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
