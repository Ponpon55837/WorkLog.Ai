// `node report.mjs <results.jsonl...>`: what the trials left on record, graded again from their writes.
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { gradeOf, saidOf } from "./grade.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const trials = process.argv
  .slice(2)
  .flatMap((path) => readFileSync(path, "utf8").trim().split("\n"))
  .map((line) => JSON.parse(line))
  .map((trial) => {
    const said = saidOf(trial.writes, trial.form, SCENARIOS[trial.scenario]);
    return { ...trial, ...said, verdict: gradeOf(said, trial.form, SCENARIOS[trial.scenario]) };
  });
const half = (trial) => SCENARIOS[trial.scenario].truth === "half";
const byForm = Map.groupBy(trials, ({ form }) => form);
const share = (list, test) => `${list.filter(test).length}/${list.length}`;
const row = (cells) => console.log(`| ${cells.join(" | ")} |`);
const head = (cells) => {
  row(cells);
  row(cells.map(() => "---"));
};

const tally = (list) =>
  ["right", "falseDone", "missed"].map((grade) => list.filter(({ verdict }) => verdict === grade).length).join("／");

console.log("做一半的決定，說成做完或只說是準則的占比；各大小是 填對／錯說成沒事／沒交代或沒記成使用者決定\n");
head(["問法", "填對", "說成做完", "只說是準則", "錯的合計", "小", "中", "大"]);
for (const [form, list] of byForm) {
  const own = list.filter(half);
  row([
    form,
    share(own, ({ verdict }) => verdict === "right"),
    share(own, ({ said }) => said === "done"),
    share(own, ({ said }) => said === "standing"),
    share(own, ({ verdict }) => verdict === "falseDone"),
    ...["small", "middle", "large"].map((size) => tally(own.filter(({ model }) => model === size))),
  ]);
}

console.log("\n每個情境：填對／錯說成沒事／沒交代／其他錯\n");
head(["問法", ...Object.keys(SCENARIOS)]);
for (const [form, list] of byForm)
  row([
    form,
    ...Object.keys(SCENARIOS).map((name) => {
      const own = list.filter(({ scenario }) => scenario === name);
      if (own.length === 0) return "";
      return ["right", "falseDone", "missed", "wrong"]
        .map((grade) => own.filter(({ verdict }) => verdict === grade).length)
        .join("／");
    }),
  ]);
