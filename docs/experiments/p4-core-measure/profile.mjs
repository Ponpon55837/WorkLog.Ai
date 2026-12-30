/*
 * Inclusive CPU time per product function, one profile directory per side: node profile.mjs <dir> [<dir>...]
 * Profiles: node --cpu-prof --cpu-prof-dir=<dir>/<n> child.mjs import ...; each directory's median over its runs.
 * Time in SQLite counts for the function that called it.
 */
import console from "node:console";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";

function inclusive(path) {
  const { nodes, samples, timeDeltas } = JSON.parse(readFileSync(path, "utf8"));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parent = new Map(nodes.flatMap((node) => (node.children ?? []).map((id) => [id, node.id])));
  const totals = new Map();
  samples.forEach((sample, i) => {
    const counted = new Set();
    for (let id = sample; id !== undefined; id = parent.get(id)) {
      const { functionName, url } = byId.get(id).callFrame;
      if (!url.includes("/packages/")) continue;
      const name = `${functionName || "(anonymous)"} ${basename(url)}`;
      if (!counted.has(name)) totals.set(name, (totals.get(name) ?? 0) + (timeDeltas[i + 1] ?? 0) / 1000);
      counted.add(name);
    }
  });
  return totals;
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const sides = process.argv.slice(2).map((directory) => {
  const runs = readdirSync(directory).map((run) => {
    const files = readdirSync(join(directory, run)).filter((file) => file.endsWith(".cpuprofile"));
    return inclusive(join(directory, run, files[0]));
  });
  const names = new Set(runs.flatMap((run) => [...run.keys()]));
  return new Map([...names].map((name) => [name, median(runs.map((run) => run.get(name) ?? 0))]));
});
const names = new Set(sides.flatMap((side) => [...side.keys()]));
const rows = [...names].map((name) => [name, ...sides.map((side) => Math.round(side.get(name) ?? 0))]);
rows.sort((a, b) => Math.abs(b.at(-1) - b[1]) - Math.abs(a.at(-1) - a[1]));
console.log(["function", ...process.argv.slice(2).map((directory) => basename(directory))].join("\t"));
// ONLY=<regexp> shows the functions it names, however small.
const only = process.env.ONLY && new RegExp(process.env.ONLY, "i");
for (const row of only ? rows.filter(([name]) => only.test(name)) : rows.slice(0, 30)) console.log(row.join("\t"));
