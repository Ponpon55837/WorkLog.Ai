// How every script here answers: one line per check, and an exit code.
//   0 every check is green    1 some check is red    2 the script itself failed    3 none is red, some are not covered
// With --baseline: 0 when the red and uncovered checks are exactly the ones baseline.json records for this script, 1
// otherwise. With --record: writes them there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { parseArgs } from "node:util";

const BASELINE = new URL("./baseline.json", import.meta.url);
/** Every option of the scripts here; one a script does not name is ignored by it. */
export const { values: FLAGS } = parseArgs({
  options: {
    baseline: { type: "boolean" },
    record: { type: "boolean" },
    seed: { type: "string" },
    count: { type: "string" },
    table: { type: "boolean" },
  },
});
const LIMIT_MS = 55_000;
const realNow = process.hrtime.bigint;
const origin = realNow();
let current = "(start)";

process.on("uncaughtException", (error) => {
  console.error(`script failed at step "${current}":`, error);
  process.exit(2);
});

/** Names the step under way. The scripts wait for nothing; a run that is too long stops here and says where. */
export function at(step) {
  current = step;
  const elapsed = Number((realNow() - origin) / 1_000_000n);
  if (elapsed > LIMIT_MS) {
    console.error(`stopped after ${elapsed} ms at step "${step}" (limit ${LIMIT_MS} ms)`);
    process.exit(2);
  }
}

export class Report {
  #checks = new Map();
  #script;

  constructor(script) {
    this.#script = script;
  }

  check(name, holds, detail) {
    this.#record(name, holds ? "green" : "red", detail);
  }

  uncovered(name, why) {
    this.#record(name, "uncovered", why);
  }

  #record(name, state, detail) {
    if (this.#checks.has(name)) throw new Error(`Two checks are named ${name}.`);
    this.#checks.set(name, state);
    const mark = { green: "green    ", red: "RED      ", uncovered: "UNCOVERED" }[state];
    console.log(`${mark} ${name}${state === "green" || detail === undefined ? "" : `\n            ${format(detail)}`}`);
  }

  finish() {
    const of = (state) => [...this.#checks].filter(([, held]) => held === state).map(([name]) => name);
    const [green, red, uncovered] = [of("green"), of("red"), of("uncovered")];
    console.log(`\n${green.length} green, ${red.length} red, ${uncovered.length} not covered`);
    const recorded = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
    if (FLAGS.record) {
      const next = Object.entries({ ...recorded, [this.#script]: { red, uncovered } }).sort();
      writeFileSync(BASELINE, `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`);
    } else if (!FLAGS.baseline) {
      process.exitCode = red.length > 0 ? 1 : uncovered.length > 0 ? 3 : 0;
      return;
    }
    const expected = FLAGS.record ? { red, uncovered } : recorded[this.#script];
    if (!expected) throw new Error(`baseline.json has no record of ${this.#script}.`);
    const drift = [
      ...red.filter((name) => !expected.red.includes(name)).map((name) => `now red: ${name}`),
      ...expected.red.filter((name) => !red.includes(name)).map((name) => `no longer red: ${name}`),
      ...uncovered.filter((name) => !expected.uncovered.includes(name)).map((name) => `now uncovered: ${name}`),
      ...expected.uncovered.filter((name) => !uncovered.includes(name)).map((name) => `now covered: ${name}`),
    ];
    console.log(drift.length === 0 ? "same as the recorded baseline" : drift.join("\n"));
    process.exitCode = drift.length === 0 ? 0 : 1;
  }
}

const format = (detail) => (typeof detail === "string" ? detail : JSON.stringify(detail));
