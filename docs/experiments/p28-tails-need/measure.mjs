// 召回帶路徑時的步數、毫秒與佔比。每個（做法、條數）先用產品的讀取探針量一次步數，再跑最多 7 次取中位數。
//   node measure.mjs <庫的資料夾> <筆數> <general|same-name> [--ways=a,b,c,d,e] [--only=1,10] [--budget=15000]
import { performance } from "node:perf_hooks";
import console from "node:console";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { mulberry32 } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { KINDS, dist, drawPath, openStore, scaleDatabase } from "./data.mjs";
import { PATH_INDEX, buildPathIndex, buildTails, useWay } from "./variants.mjs";

const { withReadProbe } = await dist("query/read-probe.js");
const [directory, count, kind, ...flags] = process.argv.slice(2);
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const ways = flag("ways", "a,b,c,d,e").split(",");
const BUDGET = Number(flag("budget", 15_000));

const source = await scaleDatabase(directory, Number(count), kind);
const path = join(source, "..", `measure-${process.pid}.sqlite`);
copyFileSync(source, path);
const store = await openStore(path);
const db = store.databaseHandle;
const size = (names) =>
  db.prepare(`SELECT COALESCE(SUM(pgsize), 0) AS n FROM dbstat WHERE name IN (SELECT value FROM json_each(?))`).get(
    JSON.stringify(names),
  ).n;
const rows = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const facts = {
  sessions: Number(count),
  kind,
  searchPaths: rows("search_paths"),
  sessionPaths: rows("session_paths"),
  distinct: rows("path_stats"),
  databaseMB: db.prepare("SELECT page_count * page_size AS n FROM pragma_page_count, pragma_page_size").get().n / 2 ** 20,
  searchPathsMB: size(["search_paths", "idx_search_paths_basename"]) / 2 ** 20,
};
if (ways.includes("c")) {
  const started = performance.now();
  buildTails(db);
  Object.assign(facts, {
    tails: rows("path_tails"),
    tailsMB: size(["path_tails"]) / 2 ** 20,
    tailsBuildMs: performance.now() - started,
  });
}
if (ways.includes("e")) {
  buildPathIndex(db);
  facts.nameIndexMB = size(["idx_search_paths_basename"]) / 2 ** 20;
  facts.pathIndexMB = size([PATH_INDEX]) / 2 ** 20;
}
console.log(JSON.stringify(facts));

const projectId = db.prepare("SELECT id FROM projects").get().id;
const random = mulberry32(99);
const files = [...new Set(Array.from({ length: 400 }, () => drawPath(random, KINDS[kind])))].slice(0, 100);
const cases = [
  ["1", files.slice(0, 1)],
  ["10", files.slice(0, 10)],
  ["20", files.slice(0, 20)],
  ["100", files],
  ["1 folder", ["src/area-3"]],
  ["1 index.ts", ["index.ts"]],
];
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const only = flag("only", "")?.split(",").filter(Boolean);
for (const [name, paths] of cases) {
  if (only.length > 0 && !only.includes(name)) continue;
  const ask = () => store.searchIndex.recall({ q: "report pipeline", paths, projectId, limit: 20 });
  for (const way of ways) {
    const spent = { ms: 0 };
    useWay(way, { spent });
    // 量步數的那一次同時是暖身；它自己就超過預算時不再重跑，毫秒用它的（探針的額外成本在內）。
    const probed = performance.now();
    const { totals } = withReadProbe(db, ask);
    const whole = [performance.now() - probed];
    const part = [spent.ms];
    if (whole[0] < BUDGET) {
      (whole.pop(), part.pop());
      const until = performance.now() + BUDGET / 4;
      for (let run = 0; run < 7 && (run === 0 || performance.now() < until); run += 1) {
        spent.ms = 0;
        const before = performance.now();
        ask();
        whole.push(performance.now() - before);
        part.push(spent.ms);
      }
    }
    const pathSteps = [...totals.bySql].reduce(
      (sum, [sql, entry]) => sum + (/search_paths|session_paths|path_tails/.test(sql) ? (entry.vmSteps ?? 0) : 0),
      0,
    );
    console.log(
      JSON.stringify({
        paths: name,
        way,
        ms: Number(median(whole).toFixed(1)),
        pathMs: Number(median(part).toFixed(1)),
        share: Number((median(part) / median(whole)).toFixed(3)),
        pathSteps,
        steps: totals.vmSteps,
        runs: whole.length,
      }),
    );
  }
}
store.close();
const { rmSync } = await import("node:fs");
for (const suffix of ["", "-wal", "-shm", ".name-lock"]) rmSync(path + suffix, { force: true });
