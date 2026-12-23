// How every script here answers: one line per check, and an exit code.
//   0 every check is green    1 some check is red    2 the script itself failed or ran too long
// --baseline: 0 when the red checks are exactly the ones baseline.json records for this script and side.
// --record: writes them there. Sides: `today` (this checkout's build), `candidate` (--candidate <dist>, --embedded).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { parseArgs } from "node:util";

const BASELINE = new URL("./baseline.json", import.meta.url);
const LIMIT_MS = 55_000;
export const { values: FLAGS } = parseArgs({
  options: {
    baseline: { type: "boolean" },
    record: { type: "boolean" },
    embedded: { type: "boolean" },
    candidate: { type: "string" },
    seed: { type: "string" },
    count: { type: "string" },
  },
});
const SIDE = FLAGS.candidate || FLAGS.embedded ? "candidate" : "today";
const DIST = FLAGS.candidate
  ? resolve(FLAGS.candidate)
  : fileURLToPath(new URL("../../../packages/storage/dist", import.meta.url));

/** A module of the storage build under test. */
export const fromDist = (name) => import(pathToFileURL(join(DIST, name)).href);

const started = process.hrtime.bigint();
let current = "(start)";
process.on("uncaughtException", (error) => {
  console.error(`script failed at step "${current}":`, error);
  process.exit(2);
});

/** Names the step under way. The scripts are synchronous; a run that is too long stops here and says where. */
export function at(step) {
  current = step;
  const elapsed = Number((process.hrtime.bigint() - started) / 1_000_000n);
  if (elapsed <= LIMIT_MS) return;
  console.error(`stopped after ${elapsed} ms at step "${step}" (limit ${LIMIT_MS} ms)`);
  process.exit(2);
}

export class Report {
  #script;
  #checks = new Map();

  constructor(script) {
    this.#script = script;
  }

  check(name, holds, detail) {
    if (this.#checks.has(name)) throw new Error(`Two checks are named ${name}.`);
    this.#checks.set(name, holds);
    const text = typeof detail === "string" ? detail : JSON.stringify(detail);
    console.log(`${holds ? "green" : "RED  "} ${name}${holds || detail === undefined ? "" : `\n${text}`}`);
  }

  finish() {
    const red = [...this.#checks].filter(([, holds]) => !holds).map(([name]) => name);
    console.log(`\n${SIDE}: ${this.#checks.size - red.length} green, ${red.length} red`);
    process.exitCode = red.length ? 1 : 0;
    if (!FLAGS.baseline && !FLAGS.record) return;
    const recorded = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
    if (FLAGS.record) {
      const next = { ...recorded, [this.#script]: { ...recorded[this.#script], [SIDE]: red } };
      writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
      process.exitCode = 0;
      return;
    }
    const known = recorded[this.#script]?.[SIDE];
    if (!known) throw new Error(`baseline.json has no ${SIDE} record of ${this.#script}.`);
    const drift = [
      ...red.filter((name) => !known.includes(name)).map((name) => `now red: ${name}`),
      ...known.filter((name) => !red.includes(name)).map((name) => `no longer red: ${name}`),
    ];
    console.log(drift.length ? drift.join("\n") : "same as the recorded baseline");
    process.exitCode = drift.length ? 1 : 0;
  }
}
