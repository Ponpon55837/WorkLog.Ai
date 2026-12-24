// Runs the three scripts side by side and prints their output one after another. Exit code 0 only when all three end as
// registered. Usage: node --no-warnings run.mjs [folder of make-released.mjs]
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const run = (script, args = []) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", join(HERE, script), ...args]);
    let output = "";
    child.stdout.on("data", (text) => (output += text));
    child.stderr.on("data", (text) => (output += text));
    child.on("close", (code) => resolve({ script, code, output }));
  });
const results = await Promise.all([
  run("run-scenarios.mjs"),
  run("run-conversion.mjs", process.argv.slice(2)),
  run("run-pages-by-file.mjs"),
]);
for (const { script, output } of results) console.log(`# ${script}\n\n${output}`);
for (const { script, code } of results) console.log(`${script}：exit ${code}`);
process.exitCode = results.every(({ code }) => code === 0) ? 0 : 1;
