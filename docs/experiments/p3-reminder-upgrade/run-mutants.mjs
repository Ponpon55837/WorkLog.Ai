// Runs the model against every wrong version, four at a time; each has to turn red. node run-mutants.mjs [depth]
import { execFile } from "node:child_process";
import process from "node:process";
import { join } from "node:path";
import { MUTANTS } from "./mutants.mjs";

const depth = process.argv[2] ?? "2";
const queue = Object.keys(MUTANTS);
const lines = new Map();
const run = (name) =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "run-model.mjs"), depth],
      { env: { ...process.env, MUTANT: name }, timeout: 110_000 },
      (error, stdout, stderr) => {
        const result = error ? undefined : JSON.parse(stdout);
        lines.set(
          name,
          error
            ? `錯誤：${stderr.split("\n").find((line) => /Error/.test(line)) ?? error.message}`
            : result.failures > 0
              ? `紅：第一個反例 ${result.examples[0]}`
              : "綠（沒抓到）",
        );
        resolve();
      },
    );
  });
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) await run(name);
  }),
);
let missed = 0;
for (const [name, { why }] of Object.entries(MUTANTS)) {
  if (!lines.get(name).startsWith("紅")) missed += 1;
  console.log(`- ${name}（${why}）：${lines.get(name)}`);
}
console.log(`錯版 ${Object.keys(MUTANTS).length} 個，變紅 ${Object.keys(MUTANTS).length - missed} 個`);
process.exitCode = missed === 0 ? 0 : 1;
