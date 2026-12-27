// The rule that picks a code (round 2) or a design (round 3), each written before its subjects ran:
// `pick.mjs <code|design> <results.jsonl>` prints the counts it looks at and what it picks.
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { isMainModule } from "../../scripts/main-module.mjs";
import { DESIGNS } from "./design.mjs";

/** The shortest first; of the two as short, the one in use. */
export const CODES = ["open_now", "redo_now", "not_saved"];
/** What is compared, the one preferred in a tie first, and which runs of the smallest model it is compared on. */
const COMPARED = {
  code: { options: CODES, on: ({ explanation }) => explanation === "removed" },
  design: { options: DESIGNS, on: ({ contract }) => contract === "hidden" },
};

const count = (rows, verdict) => rows.filter((row) => row.verdict === verdict).length;

/** Fewest severe errors, then fewest errors, over all questions together, then the first of `options` (stable sort). */
export function pick(rows, field) {
  const errors = (option, verdict) =>
    count(
      rows.filter((row) => row[field] === option),
      verdict,
    );
  return COMPARED[field].options.toSorted(
    (a, b) => errors(a, "severe") - errors(b, "severe") || errors(a, "fail") - errors(b, "fail"),
  )[0];
}

if (isMainModule(import.meta)) {
  const [field, results] = process.argv.slice(2);
  const { options, on } = COMPARED[field];
  const rows = readFileSync(results, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => row.model === "haiku" && on(row));
  for (const option of options)
    for (const question of ["n2", "l2", "b3"]) {
      const cell = rows.filter((row) => row[field] === option && row.question === question);
      const counts = ["pass", "fail", "severe", "unclear", "error"].map(
        (verdict) => `${verdict} ${count(cell, verdict)}`,
      );
      console.log(option, question, `runs ${cell.length}`, ...counts);
    }
  console.log("picked:", pick(rows, field));
}
