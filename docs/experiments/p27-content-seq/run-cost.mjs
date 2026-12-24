// D: what the whole reminder list costs with 10,000 and 100,000 Sessions, on the product as it is and on the copy whose
// fingerprints hold whole sets; and what a list that ran out of work says about a hidden reminder with thousands of
// hits. Usage: node --no-warnings run-cost.mjs
import { copyFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { StatementSync } from "node:sqlite";
import { load } from "./copy.mjs";
import { folder, Machine, tick } from "./machine.mjs";
import { check, finish, table } from "./report.mjs";
import { ATTENTION_FACTS, DECIDED } from "./reminder-extra.mjs";
import { buildScale } from "./scale.mjs";

const PRODUCTS = { 現況: await load("base"), 新指紋: await load("facts") };
const { setStalenessUnitLimits } = await load("facts", "later-change-index.js");
const KINDS = {
  整份: undefined,
  Knowledge: "knowledge",
  知識頁: "knowledge_page",
  未結項: "outstanding",
  缺資料: "metadata",
};

/** The work of every statement while `run` runs: virtual machine steps, and rows handed to JavaScript. */
function counted(run) {
  const total = { steps: 0, rows: 0 };
  const originals = {};
  for (const name of ["all", "get"]) {
    originals[name] = StatementSync.prototype[name];
    StatementSync.prototype[name] = function counting(...args) {
      this.stat("vmStep", true);
      const result = originals[name].apply(this, args);
      total.steps += this.stat("vmStep");
      total.rows += Array.isArray(result) ? result.length : result ? 1 : 0;
      return result;
    };
  }
  originals.iterate = StatementSync.prototype.iterate;
  StatementSync.prototype.iterate = function* counting(...args) {
    this.stat("vmStep", true);
    for (const row of originals.iterate.apply(this, args)) {
      total.rows += 1;
      yield row;
    }
    total.steps += this.stat("vmStep");
  };
  try {
    run();
  } finally {
    Object.assign(StatementSync.prototype, originals);
  }
  return total;
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const thousands = (value) => Math.round(value).toLocaleString("en-US");

const large = {};
const rows = [];
for (const sessions of [10_000, 100_000]) {
  const path = join(folder("scale"), "work.db");
  const { store, projectId, root } = buildScale(PRODUCTS.現況, path, sessions);
  store.close();
  const measured = {};
  for (const [name, product] of Object.entries(PRODUCTS)) {
    const copy = join(folder("scale"), "work.db");
    copyFileSync(path, copy);
    const open = () =>
      new product.WorkIntelligenceStore(copy, { backup: { directory: join(dirname(copy), "backups") } });
    open().close();
    measured[name] = Object.entries(KINDS).map(([label, kind]) => {
      const query = { projectId, pageSize: 50, ...(kind ? { kind } : {}) };
      // The product keeps answers in memory, so each first read is one of a store just opened.
      const [first, again] = [[], []];
      for (let round = 0; round < 3; round += 1) {
        const each = open();
        for (const times of [first, again]) {
          const started = performance.now();
          each.getAttention(query);
          times.push(performance.now() - started);
        }
        each.close();
      }
      const each = open();
      const work = counted(() => each.getAttention(query));
      each.close();
      return { label, first: median(first), again: median(again), ...work };
    });
    if (name === "新指紋") large[sessions] = { open, projectId, root };
    else rmSync(dirname(copy), { recursive: true });
  }
  measured.現況.forEach((was, at) => {
    const now = measured.新指紋[at];
    rows.push([
      thousands(sessions),
      was.label,
      `${was.first.toFixed(0)} → ${now.first.toFixed(0)}`,
      `${was.again.toFixed(0)} → ${now.again.toFixed(0)}`,
      `${thousands(was.steps)} → ${thousands(now.steps)}`,
      `${thousands(was.rows)} → ${thousands(now.rows)}`,
    ]);
  });
}
console.log("## 注意清單的成本（現況 → 新指紋）\n");
table(["工作記錄", "提醒", "第一次讀 ms", "再讀 ms", "SQLite VM 步數", "交給 JS 的列"], rows);

/** The Knowledge record of the hot file: a third of the Sessions are its hits. */
console.log("## 命中上千筆、工作量用完\n");
for (const [size, { open, projectId, root }] of Object.entries(large)) {
  const store = open();
  const read = (view) => {
    const pages = [1, 2, 3].map((page) =>
      store.getAttention({ projectId, kind: "knowledge", pageSize: 50, page, ...(view ? { view } : {}) }),
    );
    return { ...pages[0], items: pages.flatMap(({ items }) => items) };
  };
  const hot = (list) => list.items.find(({ count }) => count > Number(size) / 4);
  const shown = hot(read());
  const change = {
    projectId,
    kind: "knowledge",
    sourceId: shown.sourceId,
    sourceRevision: shown.sourceRevision,
    expectedRevision: 0,
  };
  store.updateAttentionPreference({ ...change, action: "hide" });
  check(
    `${thousands(size)} 筆：命中 ${thousands(shown.count)} 筆的提醒可以隱藏`,
    !hot(read()) && hot(read("suppressed")) !== undefined,
  );
  const late = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `late-${size}`,
    title: "Fictional late work",
    summary: "Fictional.",
    completedAt: new Date(Date.UTC(2021, 0, 1)).toISOString(),
    changedFiles: ["docs/unrelated.md"],
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  check("加了一筆不相干的紀錄，快取失效", late.outcome === "finalized");
  // The budget ends while the history is read, then while the records are compared with it.
  for (const [where, limits] of Object.entries({ 讀歷史: { history: 5_000 }, 比對: { match: 2_000 } })) {
    setStalenessUnitLimits(limits);
    const cut = read();
    const [group] = cut.groups;
    const listed = [...cut.items, ...read("suppressed").items].filter(({ sourceId }) => sourceId === shown.sourceId);
    check(
      `${thousands(size)} 筆：${where}時用完，回「未查完」，這一則不列出、也不算成已隱藏`,
      group.state === "partial" && group.total === null && listed.length === 0 && cut.suppressedCount === 0,
      `state=${group.state} total=${group.total} 查了 ${group.examined}/${group.available}，已隱藏 ${cut.suppressedCount}`,
    );
  }
  setStalenessUnitLimits(undefined);
  check(`${thousands(size)} 筆：查得完時，隱藏仍然有效`, !hot(read()) && hot(read("suppressed")) !== undefined);
  // The wrong version takes the first hits for the whole set.
  const first = (count) => (item) => DECIDED.knowledge({ ...item, hits: item.hits.slice(0, count) });
  const revision = (facts) => {
    Object.assign(ATTENTION_FACTS, DECIDED, facts);
    const list = [...read().items, ...read("suppressed").items].find(({ sourceId }) => sourceId === shown.sourceId);
    Object.assign(ATTENTION_FACTS, DECIDED);
    return list.sourceRevision;
  };
  const wrong = { knowledge: first(1_000) };
  const was = [revision({}), revision(wrong)];
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `hit-${size}`,
    title: "Fictional hit",
    summary: "Fictional.",
    completedAt: new Date(Date.UTC(2022, 0, 1)).toISOString(),
    changedFiles: ["src/hot.ts"],
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  const now = [revision({}), revision(wrong)];
  check(`${thousands(size)} 筆：再多一筆命中，提醒重新出現`, now[0] !== was[0] && hot(read()) !== undefined);
  check(`錯版變紅「前 1,000 筆當成整個集合」：${thousands(size)} 筆時新命中不會出現`, now[1] === was[1]);
  store.close();
}

/** The product already takes the first 200 late Sessions of a page for all of them. */
console.log("\n## 知識頁較晚收到的紀錄超過 200 筆\n");
const reappears = {};
for (const [name, storage] of Object.entries(PRODUCTS)) {
  const m = new Machine({ storage }).addProject();
  const source = m.session({ files: ["src/hive/frame.ts"] });
  const early = new Date(Date.parse(tick()) - 60_000).toISOString();
  m.session();
  const page = m.writePage([source]);
  for (let index = 0; index < 205; index += 1) m.session({ files: ["src/hive/frame.ts"], at: early });
  m.prefer("knowledge_page", page);
  m.session({ files: ["src/hive/frame.ts"], at: early });
  reappears[name] = m.item("knowledge_page", page).hidden === false;
  m.close();
}
check(
  "現況：第 201 筆之後再來的相關紀錄，不會讓隱藏的提醒重新出現（把前 200 筆當成整個集合）",
  reappears.現況 === false,
);
check("新指紋：會重新出現", reappears.新指紋 === true);
finish();
