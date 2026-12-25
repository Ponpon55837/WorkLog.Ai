// One line per issue from the JSON lines run.sh leaves: symptoms and acceptance checks passed on each build.
import console from "node:console";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const directory = process.argv[2];
const verbose = !process.argv.includes("--short");
for (const file of readdirSync(directory).filter((name) => name.endsWith(".json")).sort()) {
  const text = readFileSync(join(directory, file), "utf8").trim();
  if (!text) {
    console.log(`${file}: NO RESULT ${readFileSync(join(directory, file.replace(".json", ".err")), "utf8").slice(0, 700)}`);
    continue;
  }
  const { issue, root, checks } = JSON.parse(text.split("\n").at(-1));
  const count = (kind) => {
    const of = checks.filter((check) => check.kind === kind);
    return `${of.filter((check) => check.ok).length}/${of.length}`;
  };
  console.log(`#${issue} ${root}: symptom ${count("symptom")}, acceptance ${count("accept")}`);
  if (!verbose) continue;
  for (const check of checks) {
    if (check.kind === "note") console.log(`    note ${check.text}: ${JSON.stringify(check.value).slice(0, 400)}`);
    else if (!check.ok)
      console.log(`    FAIL [${check.item}] ${check.text}\n         got ${JSON.stringify(check.actual)?.slice(0, 260)}\n         want ${JSON.stringify(check.expected)?.slice(0, 260)}`);
  }
}
