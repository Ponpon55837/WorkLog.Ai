// 隨機召回，三種做法（加 bIndex、d、e）和產品現行答案逐筆比；再跑錯版，每個都要被抓到。
// 一次比兩樣：排名裡的每一筆（分數、路徑分數、命中路徑，不截斷），以及實際回傳的前 8 筆答案。
//   node equivalence.mjs <工作資料夾> --kind=plain|odd [--part=ways|mutants] [--queries=500] [--seed=7]
// 報告的 2,000 次是 seed 1 到 4 各 500 次，見 run-all.sh。
import console from "node:console";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { mulberry32 } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { build, dist, openStore } from "./data.mjs";
import { buildPathIndex, buildTails, tailsOf, useWay } from "./variants.mjs";

const { normalizePath, pathMatchStrength } = await dist("search-text.js");

const [directory, ...flags] = process.argv.slice(2);
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const QUERIES = Number(flag("queries", 500));
const SEED = Number(flag("seed", 7));
const PART = flag("part", "ways");
const KIND = flag("kind", "plain");

const SESSIONS = 400;
const HEADS = ["src", "lib", "app", "packages/core/src", "deep/er/src"];
const MIDDLES = ["ui", "ui/list", "src", "src/ui", "a_b", "a%b", "café", "資料夾", "ui.ts"];
const NAMES = ["index.ts", "main.ts", "list.ts", "README.md", "café.ts", "設定.json", "src", "a%.ts", "a_.ts", "ui"];

const random = mulberry32(SEED);
const pick = (list) => list[Math.floor(random() * list.length)];
/** 詞彙很小，所以同名、段尾、資料夾巢狀都常撞到。 */
const plain = () =>
  [
    ...(random() < 0.85 ? [pick(HEADS)] : []),
    ...(random() < 0.75 ? [pick(MIDDLES)] : []),
    ...(random() < 0.25 ? [pick(MIDDLES)] : []),
    pick(NAMES),
  ].join("/");
/** 兩份事實推導規則不同的寫法。 */
const ODD = {
  root: (p) => `@ROOT@/${p}`,
  project: (p) => `Synthetic/${p}`,
  line: (p) => `${p}:12`,
  anchor: (p) => `${p}#L3`,
  slashes: (p) => p.replace("/", "//"),
  nfd: (p) => p.normalize("NFD"),
  space: (p) => ` ${p}`,
  case: (p) => p.toUpperCase(),
  backslash: (p) => p.replaceAll("/", "\\"),
  dot: (p) => `./${p}`,
};

function fixture(odd) {
  return {
    filesOf(i) {
      const count = i % 211 === 5 ? 45 : 1 + Math.floor(random() * 5);
      return Array.from({ length: count }, () => {
        const path = plain();
        return odd && random() < 0.08 ? pick(Object.values(ODD))(path).replace("@ROOT@", root) : path;
      });
    },
    changesOf: (i, files) =>
      i % 9 === 0 ? [{ path: files[0], previousPath: `old/${plain()}`, status: "renamed" }] : [],
    referencesOf: () => [plain(), plain()],
  };
}
const root = join(directory, `${KIND}-${PART}-${SEED}`, "workspace-root");

const strip = (value) => JSON.stringify(value);
function answer(store, ask) {
  const index = store.searchIndex;
  const { ranked, pathScanSkipped } = index.rank(ask, false);
  const hits = ranked.map(({ doc, score }) => ({
    type: doc.type,
    id: doc.id,
    date: doc.date,
    score,
    pathScore: doc.pathScore,
    paths: [...doc.matchedPaths],
  }));
  return { hits, pathScanSkipped, returned: index.recall(ask) };
}
const question = (projectId) => {
  const count = random() < 0.7 ? 1 : 1 + Math.floor(random() * 12);
  const path = () => {
    const full = plain();
    const roll = random();
    if (roll < 0.35) return full;
    if (roll < 0.55) return `workspace/checkout/${full}`;
    if (roll < 0.75) return tailsOf(full).at(Math.floor(random() * tailsOf(full).length));
    if (roll < 0.95) return full.split("/").slice(0, -1).join("/") || "src";
    return `old/${full}`;
  };
  const roll = random();
  return {
    ...(random() < 0.3 ? { q: pick(["graph renderer", "billing sync", "synthetic rule"]) } : {}),
    paths: Array.from({ length: count }, path),
    ...(random() < 0.8 ? { projectId } : {}),
    ...(roll < 0.2 ? { types: ["session"] } : roll < 0.3 ? { types: ["knowledge"] } : {}),
    ...(random() < 0.2 ? { range: { start: "2023-06-01T00:00:00.000Z", end: "2025-01-01T00:00:00.000Z" } } : {}),
    limit: 8,
  };
};

/** 一條查詢與一條儲存路徑靠哪條規則相符。 */
function rule(stored, queried) {
  if (stored === queried) return "相等";
  if (stored.endsWith(`/${queried}`)) return "儲存路徑以查詢結尾";
  if (queried.endsWith(`/${stored}`)) return "查詢以儲存路徑結尾";
  return pathMatchStrength(stored, queried) > 0 ? "資料夾" : "不符";
}

/** 答案差在哪些紀錄，每筆歸到一個原因。 */
function explain(db, ask, truth, got) {
  const contexts = db.prepare("SELECT name, root_path AS rootPath FROM projects").all();
  const queries = ask.paths.map((p) => normalizePath(p, ask.projectId ? contexts : []));
  const keyOf = (hit) => `${hit.type}:${hit.id}`;
  const [left, right] = [truth, got].map((r) => new Map(r.hits.map((hit) => [keyOf(hit), hit])));
  const reasons = new Set();
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    if (strip(left.get(key)) === strip(right.get(key))) continue;
    const [type, id] = key.split(":");
    const paths = db.prepare("SELECT path FROM search_paths WHERE doc_type = ? AND doc_id = ?").all(type, id);
    const kept = db.prepare("SELECT path_key FROM session_paths WHERE session_id = ? AND role = 'changed'").all(id);
    const same = strip(paths.map((r) => r.path).sort()) === strip(kept.map((r) => r.path_key).sort());
    const side = !right.has(key) ? "少" : !left.has(key) ? "多" : "分數或命中路徑不同";
    if (type === "session" && !same) reasons.add(`${side}：兩份投影的路徑正規化不同`);
    else {
      const rules = new Set(paths.flatMap(({ path }) => queries.map((q) => rule(path, q))).filter((r) => r !== "不符"));
      reasons.add(`${side}：${[...rules].sort().join("＋") || "沒有規則相符"}`);
    }
  }
  if (reasons.size === 0) reasons.add("只差信心、順序或完整度");
  return reasons;
}

function compare(store, asks, truths, way, mutant) {
  useWay(way, { mutant });
  const classes = new Map();
  let different = 0;
  asks.forEach((ask, i) => {
    const got = answer(store, ask);
    if (strip(got) === truths[i].text) return;
    different += 1;
    for (const reason of explain(store.databaseHandle, ask, truths[i].value, got))
      classes.set(reason, (classes.get(reason) ?? 0) + 1);
  });
  return { different, classes };
}

const print = (name, { different, classes }) => {
  console.log(`${name.padEnd(30)} 不同 ${String(different).padStart(5)} / ${QUERIES}`);
  for (const [reason, count] of [...classes].sort((a, b) => b[1] - a[1]).slice(0, 6))
    console.log(`    ${String(count).padStart(5)}  ${reason}`);
};

let failed = false;
{
  const kind = KIND;
  const path = join(directory, `${kind}-${PART}-${SEED}`, "data.sqlite");
  const given = fixture(kind === "odd");
  if (!existsSync(path)) await build({ path, count: SESSIONS, ...given });
  const store = await openStore(path);
  const db = store.databaseHandle;
  // 時鐘固定：分數含新近度。
  Date.now = () => Date.parse("2026-01-01T00:00:00.000Z");
  const projectId = db.prepare("SELECT id FROM projects").get().id;
  const asks = Array.from({ length: QUERIES }, () => question(projectId));
  useWay("a");
  const truths = asks.map((ask) => {
    const value = answer(store, ask);
    return { value, text: strip(value) };
  });
  const matched = truths.filter(({ value }) => value.hits.length > 0).length;
  console.log(`\n== ${kind}：seed ${SEED}，${SESSIONS} 筆 Session，${QUERIES} 次召回，${matched} 次有命中`);
  if (matched < QUERIES / 2) throw new Error("太多空答案，比對沒有意義。");
  buildTails(db);
  buildPathIndex(db);
  if (PART === "ways") {
    for (const way of ["b", "bIndex", "c", "d", "e"]) {
      const result = compare(store, asks, truths, way);
      print(way, result);
      if (["c", "d", "e"].includes(way) && result.different > 0) failed = true;
      if (way === "bIndex" && result.different === 0) failed = true;
      if (way === "b" && kind === "plain" && result.different > 0) failed = true;
    }
  } else {
    const mutants = [
      ["c", "miss-tail", "漏比對：少存最長以外的段尾"],
      ["c", "extra-late", "多比對：漏掉日期範圍的上界"],
      ["c", "extra-prefix", "多撈：資料夾區段不以 / 起算；計分前的 pathMatchStrength 會濾掉", true],
      ["b", "extra-rename", "多比對：把改名的舊路徑也算進來"],
      ["d", "miss-inner-folder", "漏比對：只認開頭的資料夾"],
      ["e", "miss-inner-folder", "漏比對：只認開頭的資料夾"],
    ];
    for (const [way, mutant, about, harmless = false] of mutants) {
      buildTails(db, mutant);
      const result = compare(store, asks, truths, way, mutant);
      print(`${way} ${mutant}`, result);
      console.log(`    ${result.different > 0 ? "變紅" : harmless ? "等價，預期不變" : "沒有抓到"}（${about}）`);
      if ((result.different === 0) !== harmless) failed = true;
    }
  }
  db.exec("DROP TABLE path_tails");
  store.close();
}
console.log(failed ? "\n結果：不符預期" : "\n結果：符合預期");
process.exitCode = failed ? 1 : 0;
