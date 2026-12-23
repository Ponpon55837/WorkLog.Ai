// 重跑全部模型並寫出同名的 .model.out：node run-models.mjs（約一分鐘，同時最多 3 個子行程）
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const run = (file, args, env) =>
  new Promise((resolve) => {
    let text = "";
    const child = spawn(process.execPath, ["--max-old-space-size=3000", join(here, file), ...args], { env: { ...process.env, ...env } });
    child.stdout.on("data", (d) => (text += d));
    child.stderr.on("data", (d) => (text += d));
    child.on("close", () => resolve(text.trimEnd()));
  });
async function pool(jobs) {
  const out = [];
  let next = 0;
  await Promise.all([0, 1, 2].map(async () => { while (next < jobs.length) { const n = next++; out[n] = await run(...jobs[n]); } }));
  return out;
}
const total = (texts, re) => texts.reduce((sum, t) => sum + Number(t.match(re)?.[1] ?? NaN), 0);
async function model(name, configs, mutants, gaps, mutantEnv) {
  const file = `${name}.model.mjs`;
  const good = await pool(configs.map((env) => [file, ["55"], env]));
  const red = await pool(mutants.map((m) => [file, ["40", m], mutantEnv]));
  const gap = await pool(gaps.map((m) => [file, ["40", m], mutantEnv]));
  const isRed = (t) => /反例 [1-9]/.test(t);
  const lines = [
    `窮舉結果：反例 ${total(good, /反例 (\d+)/)}｜狀態 ${total(good, /狀態 (\d+)/)}`,
    `錯版：紅 ${red.filter(isRed).length}`,
    `共 ${configs.length} 組上限，${good.every((t) => /｜走完｜/.test(t)) ? "每組都走完" : "有的沒走完"}；狀態數是各組相加，組與組之間有重複；錯版共 ${mutants.length} 個`,
    "", "## 正版", ...good.map((t, n) => `${JSON.stringify(configs[n])}\n${t}`),
    "", "## 錯版（找到第一個反例就停）", ...red,
    ...(gaps.length ? ["", "## 發現的情境（不算在錯版裡：照基準現有的寫法或設計沒寫清楚的做法）", ...gap] : []),
  ];
  writeFileSync(join(here, `${name}.model.out`), lines.join("\n") + "\n");
  console.log(name, lines.slice(0, 3).join(" / "));
}
await model(
  "projection-progress",
  [{ WRITES: "2", ADMIN: "1" }, { WRITES: "1", ADMIN: "2" }, { WRITES: "3", ADMIN: "0" }, { WRITES: "0", ADMIN: "3" }, { DATA: "1", WRITES: "2", ADMIN: "2" }, { DATA: "1", WRITES: "3", ADMIN: "1" }],
  ["current-ignores-queue", "skip-reported-complete", "reclaim-ignores-building", "reclaim-max", "reset-keeps-cursor", "version-ignored", "enumerate-facts-only", "build-ends-at-now", "split-revision-group", "advance-to-counter", "own-commit-no-wake", "busy-forgets", "catch-up-cursor-null"],
  ["respell-without-reset", "revision-rolled-back", "restore-clears-queue-only", "cache-keyed-on-revision"],
  { WRITES: "2", ADMIN: "2" },
);
await model("projection-walk", [{ CHANGES: "5" }], ["current-ignores-walk", "walk-keeps-position", "group-covered-without-walk", "group-misses-column"], [], {});
writeFileSync(join(here, "rebuild-restart.model.out"), (await run("rebuild-restart.model.mjs", [], {})) + "\n");
