// Median and maximum of the repeated runs of a script: `node summarize.mjs <results.jsonl> <key,key,...>`; every
// number of a line is summarized over the lines whose keys are equal, as "median (max)".
import { readFileSync } from "node:fs";
import process from "node:process";

const [file, keys] = process.argv.slice(2);
const groups = new Map();
const numbers = (value, path = "") =>
  typeof value === "number"
    ? [[path, value]]
    : value && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).flatMap(([key, inner]) => numbers(inner, path ? `${path}.${key}` : key))
      : [];
for (const line of readFileSync(file, "utf8").split("\n").filter((text) => text.startsWith("{"))) {
  const row = JSON.parse(line);
  const name = keys.split(",").map((key) => row[key]).join(" ");
  groups.set(name, [...(groups.get(name) ?? []), row]);
}
for (const [name, rows] of groups) {
  const parts = new Map();
  for (const row of rows) for (const [path, n] of numbers(row)) parts.set(path, [...(parts.get(path) ?? []), n]);
  const text = [...parts].map(([path, list]) => {
    const sorted = [...list].sort((a, b) => a - b);
    return `${path}=${sorted[Math.floor((sorted.length - 1) / 2)]} (${sorted.at(-1)})`;
  });
  const done = rows.some((row) => "done" in row) ? ` done=${rows.filter((row) => row.done).length}/${rows.length}` : "";
  console.log(`${name} [${rows.length} runs]${done}: ${text.join(", ")}`);
}
