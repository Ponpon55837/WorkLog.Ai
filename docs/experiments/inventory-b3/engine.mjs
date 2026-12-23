// The search the models of this folder share: breadth first over deduplicated states, every state checked by what it is
// (never by which calls ran). A model gives `roots`, `next(state)` and `check(state, before, step)`.
import { writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const clone = (value) => JSON.parse(JSON.stringify(value));

/** Runs the search until no state is new, `depth` layers are done or `ms` is spent. One example, the shortest, per criterion. */
export function search({ roots, next, check, key }, { depth = 99, ms = 40_000, stopAtFirst = false } = {}) {
  const started = Date.now();
  const seen = new Set();
  const found = new Map();
  let level = [];
  const visit = (state, before, step, path) => {
    const id = key(state);
    if (before !== undefined) for (const name of check(state, before, step)) if (!found.has(name)) found.set(name, path);
    if (seen.has(id)) return;
    seen.add(id);
    if (before === undefined) for (const name of check(state, state, "start")) if (!found.has(name)) found.set(name, path);
    level.push([state, path]);
  };
  for (const [name, state] of roots) visit(state, undefined, undefined, [name]);
  let layer = 0;
  while (level.length > 0 && layer < depth) {
    const current = level;
    level = [];
    for (const [state, path] of current) {
      if (Date.now() - started > ms || (stopAtFirst && found.size > 0)) return { found, states: seen.size, layer, whole: false };
      for (const [name, after] of next(state)) visit(after, state, name, [...path, name]);
    }
    layer += 1;
  }
  return { found, states: seen.size, layer, whole: level.length === 0 };
}

/** Writes `<model>.out` beside the model and prints it: the design as written, then each wrong version and each repair. */
export function report(url, model, { options = {}, wrong, repairs = [] }) {
  const lines = [];
  const main = search(model({}), options);
  lines.push(`窮舉結果：反例 ${main.found.size}｜狀態 ${main.states}`);
  const reds = wrong.map((name) => [name, search(model({ [name]: true }), { ...options, ms: 5_000 })]);
  const extra = ([, result]) => [...result.found.keys()].filter((name) => !main.found.has(name));
  // A wrong version is red only through a criterion the unchanged rules pass.
  lines.push(`錯版：紅 ${reds.filter((entry) => extra(entry).length > 0).length}`);
  lines.push(`走完：${main.whole ? "是，沒有新狀態" : "否"}，完整走過 ${main.layer} 層`);
  for (const [name, path] of main.found) lines.push(`反例｜${name}｜${path.join(" → ")}`);
  for (const entry of reds) {
    const [name, result] = entry;
    const [first, ...others] = extra(entry);
    lines.push(`錯版｜${name}｜${first ? `紅：${first}｜${result.found.get(first).join(" → ")}${others.length > 0 ? `｜另有：${others.join("、")}` : ""}` : "綠（沒有被抓到）"}`);
  }
  for (const flags of repairs) {
    const result = search(model(Object.fromEntries(flags.map((name) => [name, true]))), { ...options, ms: 10_000 });
    const reach = `狀態 ${result.states}，${result.whole ? "走完" : `完整走過 ${result.layer} 層`}`;
    lines.push(`改法｜${flags.join("＋")}｜反例 ${result.found.size}（${[...result.found.keys()].join("、") || "無"}）｜${reach}`);
  }
  writeFileSync(fileURLToPath(url).replace(/\.mjs$/, ".out"), `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
}
