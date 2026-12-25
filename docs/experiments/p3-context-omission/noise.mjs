// How large n gets when records share only common words with the task: n as ranked, and by the existing stronger rules.
// Usage: node noise.mjs 200|2000|20000
import console from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { random, settle, world } from "./world.mjs";

const N = Number(process.argv[2] ?? 200);
const next = random(20270101);
const pick = (list) => list[Math.floor(next() * list.length)];
// Words with the share of records that hold each: what a real history of one product looks like.
const common = [["fix", 0.4], ["update", 0.35], ["page", 0.25], ["error", 0.2], ["list", 0.2], ["login", 0.03], ["export", 0.08]];
const commonZh = [["修正", 0.4], ["更新", 0.35], ["頁面", 0.25], ["錯誤", 0.2], ["清單", 0.2], ["登入", 0.03], ["匯出", 0.08]];
const filler = Array.from({ length: 3000 }, (_, i) => `term${i.toString(36)}`);
const text = () => {
  const words = [...common, ...commonZh].filter(([, share]) => next() < share).map(([word]) => word);
  while (words.length < 14) words.splice(Math.floor(next() * words.length), 0, pick(filler));
  return words.join(" ");
};
const started = performance.now();
const w = world({ file: true });
const { root, id } = w.addProject("noise");
const target = w.session(root, "Fix login page error after token expiry", { summary: "修正登入頁面錯誤：權杖過期後重新導向。" });
for (let i = 0; i < N; i += 1) {
  if (i % 5 === 4) w.knowledge(root, text().slice(0, 100), { body: text() });
  else w.session(root, text().slice(0, 100), { summary: text() });
}
settle(w.store);
console.log(JSON.stringify({ records: N, seedMs: Math.round(performance.now() - started) }));
const index = w.store.searchIndex;
for (const task of [
  "fix login page error",
  "修正登入頁面錯誤",
  "fix error on export list page",
  "update list",
  "Fix the login page error that appears after the token expires and update the export list",
  "fix kestrel sluice calibration",
  "fix",
]) {
  const { ranked } = index.rank({ q: task, projectId: id, limit: 20 }, false);
  const n = (test) => ["session", "knowledge"].map((type) => ranked.filter((e) => e.doc.type === type && test(e)).length);
  const top = ranked[0]?.score ?? 0;
  console.log(JSON.stringify({
    task: task.slice(0, 40),
    ranked: n(() => true),
    confident: n((e) => e.doc.matchedPaths.size > 0 || e.structuredCoverage >= 0.5),
    third_of_top: n((e) => e.score >= top * 0.3),
    allWords: n((e) => e.coverage > 0.999),
    targetRank: ranked.findIndex((e) => e.doc.id === target) + 1,
  }));
}
w.close();
