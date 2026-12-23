// How every script here answers.
//   exit 0 every check is green    1 some check is red    2 the script itself failed or ran too long
// With --baseline: 0 when the red checks are exactly the ones baseline.json records for this script, 1 otherwise.
// With --record: writes them there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { URL } from "node:url";
import { parseArgs } from "node:util";

const BASELINE = new URL("./baseline.json", import.meta.url);
export const { values: FLAGS } = parseArgs({
  options: {
    baseline: { type: "boolean" },
    record: { type: "boolean" },
    seed: { type: "string" },
    count: { type: "string" },
  },
});
const LIMIT_MS = 55_000;
let current = "(start)";

process.on("uncaughtException", (error) => {
  console.error(`script failed at step "${current}":`, error);
  process.exit(2);
});

/** Names the step under way; a run that is too long, or an answer that never comes, stops here and says where. */
export function at(step) {
  current = step;
}
const watchdog = setTimeout(() => {
  console.error(`stopped after ${LIMIT_MS} ms at step "${current}"`);
  process.exit(2);
}, LIMIT_MS);

/** Lets the process end: call it when the script's last check is done. */
export const stop = () => clearTimeout(watchdog);

export class Report {
  #red = [];
  #names = new Set();

  constructor(script) {
    this.script = script;
  }

  check(name, holds, detail) {
    if (this.#names.has(name)) throw new Error(`Two checks are named ${name}.`);
    this.#names.add(name);
    if (!holds) this.#red.push(name);
    const text = typeof detail === "string" ? detail : JSON.stringify(detail);
    console.log(`${holds ? "green" : "RED  "} ${name}${holds || detail === undefined ? "" : `\n      ${text}`}`);
  }

  finish() {
    stop();
    const red = this.#red.sort();
    console.log(`\n${this.#names.size - red.length} green, ${red.length} red`);
    process.exitCode = red.length > 0 ? 1 : 0;
    if (!FLAGS.record && !FLAGS.baseline) return;
    const recorded = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
    if (FLAGS.record) {
      recorded[this.script] = red;
      const sorted = Object.fromEntries(Object.entries(recorded).sort(([left], [right]) => (left < right ? -1 : 1)));
      writeFileSync(BASELINE, `${JSON.stringify(sorted, null, 2)}\n`);
    }
    const expected = recorded[this.script];
    if (!expected) throw new Error(`baseline.json has no record of ${this.script}.`);
    const drift = [
      ...red.filter((name) => !expected.includes(name)).map((name) => `now red: ${name}`),
      ...expected.filter((name) => !red.includes(name)).map((name) => `no longer red: ${name}`),
    ];
    console.log(drift.length === 0 ? "same as the recorded baseline" : drift.join("\n"));
    process.exitCode = drift.length === 0 ? 0 : 1;
  }
}
