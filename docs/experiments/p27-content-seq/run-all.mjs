// Runs every script one after another and writes what each printed to `output/`. The four copies of the product are made
// first. Exit code 0 only when every script ends with 0. Usage: node --no-warnings run-all.mjs
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { copyOf, VARIANTS } from "./copy.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = [
  ["run-columns.mjs"],
  ["run-upgrade.mjs"],
  ["run-reports.mjs"],
  ["run-reports-random.mjs"],
  ["run-readers.mjs"],
  ["run-pages.mjs"],
  ["run-pages-random.mjs"],
  ["run-reminders.mjs"],
  ["run-reminders-random.mjs", "1"],
  ["run-reminders-random.mjs", "2"],
  ["run-reminders-random.mjs", "3"],
  ["run-cost.mjs"],
];
for (const variant of Object.keys(VARIANTS)) copyOf(variant);
mkdirSync(join(HERE, "output"), { recursive: true });
const codes = SCRIPTS.map(([script, ...args]) => {
  const started = Date.now();
  const options = { encoding: "utf8", maxBuffer: 1 << 28 };
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--no-warnings", join(HERE, script), ...args],
    options,
  );
  const name = [script.replace(".mjs", ""), ...args].join("-");
  writeFileSync(join(HERE, "output", `${name}.md`), `# ${[script, ...args].join(" ")}\n\n${stdout}${stderr}`);
  console.log(
    `${name}：exit ${status}，${((Date.now() - started) / 1000).toFixed(0)} 秒，${stdout.trim().split("\n").at(-1)}`,
  );
  return status;
});
process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
