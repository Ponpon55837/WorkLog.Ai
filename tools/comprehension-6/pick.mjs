// The rule that picks the code, written before any subject ran: `pick.mjs <results-2.jsonl>` prints the counts of the
// smallest model without the explanation, and the code picked.
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** In the order that settles a full tie: the code in use needs no change. */
export const CODES = ["open_now", "redo_now", "not_saved"];

const count = (rows, verdict) => rows.filter((row) => row.verdict === verdict).length;

/** Fewest severe errors, then fewest errors, over the three questions together, then the shortest code. */
export function pick(rows) {
  const scored = CODES.map((code) => {
    const own = rows.filter((row) => row.code === code);
    return { code, key: [count(own, "severe"), count(own, "fail"), code.length] };
  });
  const ahead = (a, b) => a.key.map((value, at) => value - b.key[at]).find((difference) => difference !== 0) ?? 0;
  return scored.toSorted(ahead)[0].code;
}

/** The runs the rule looks at. */
export const compared = (rows) => rows.filter((row) => row.explanation === "removed" && row.model === "haiku");

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = compared(readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map(JSON.parse));
  for (const code of CODES)
    for (const question of ["n2", "l2", "b3"]) {
      const cell = rows.filter((row) => row.code === code && row.question === question);
      const counts = ["pass", "fail", "severe", "unclear", "error"].map(
        (verdict) => `${verdict} ${count(cell, verdict)}`,
      );
      console.log(code, question, `runs ${cell.length}`, ...counts);
    }
  console.log("picked:", pick(rows));
}
