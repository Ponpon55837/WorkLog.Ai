// The report of ../exit-open-requests with this folder's own baseline.json; the exit codes are the same:
//   0 every check is green    1 some check is red    2 the script itself failed    3 none is red, some are not covered
// With --baseline: 0 when red and uncovered are exactly what baseline.json records. With --record: writes them there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { TABLE_NAME } from "./args.mjs";
import { FLAGS, Report as Printed } from "../exit-open-requests/report.mjs";
import { TABLES } from "./tables.mjs";

export { at, FLAGS } from "../exit-open-requests/report.mjs";
export { TABLE_NAME };
if (TABLE_NAME !== undefined && !Object.hasOwn(TABLES, TABLE_NAME)) {
  throw new Error(`--table takes one of ${Object.keys(TABLES).join(", ")}.`);
}

/** The tables this run is about. */
export const chosen = (names) => (TABLE_NAME === undefined ? names : names.filter((name) => name === TABLE_NAME));

export class Report extends Printed {
  #red = [];
  #uncovered = [];
  #green = 0;
  #name;

  constructor(name) {
    super(name);
    this.#name = TABLE_NAME === undefined ? name : `${name} ${TABLE_NAME}`;
  }

  check(name, holds, detail) {
    super.check(name, holds, detail);
    if (holds) this.#green += 1;
    else this.#red.push(name);
  }

  uncovered(name, why) {
    super.uncovered(name, why);
    this.#uncovered.push(name);
  }

  finish() {
    const found = { red: this.#red, uncovered: this.#uncovered };
    console.log(`\n${this.#green} green, ${found.red.length} red, ${found.uncovered.length} not covered`);
    if (!FLAGS.baseline && !FLAGS.record) {
      process.exitCode = found.red.length > 0 ? 1 : found.uncovered.length > 0 ? 3 : 0;
      return;
    }
    const file = new URL("./baseline.json", import.meta.url);
    const recorded = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    if (FLAGS.record) {
      recorded[this.#name] = found;
      const sorted = Object.fromEntries(Object.entries(recorded).sort(([a], [b]) => (a < b ? -1 : 1)));
      writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
    }
    const expected = recorded[this.#name];
    if (!expected) throw new Error(`baseline.json has no record of ${this.#name}.`);
    const drift = ["red", "uncovered"].flatMap((state) => [
      ...found[state].filter((name) => !expected[state].includes(name)).map((name) => `now ${state}: ${name}`),
      ...expected[state].filter((name) => !found[state].includes(name)).map((name) => `no longer ${state}: ${name}`),
    ]);
    console.log(drift.length === 0 ? "same as the recorded baseline" : drift.join("\n"));
    process.exitCode = drift.length === 0 ? 0 : 1;
  }
}
