// One line per check, and an exit code: 0 all green, 1 some red, 2 the script failed or ran past its limit.
// --baseline: 0 when the red checks are exactly the recorded ones. --record writes them. --seed and --count: see README.
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { parseArgs } from "node:util";

const BASELINE = new URL("./baseline.json", import.meta.url);
export const { values: FLAGS } = parseArgs({
  options: {
    baseline: { type: "boolean" },
    record: { type: "boolean" },
    seed: { type: "string", default: "1" },
    count: { type: "string" },
  },
});

const LIMIT_MS = 55_000;
const now = process.hrtime.bigint;
const origin = now();
let current = "(start)";
process.on("uncaughtException", (error) => {
  console.error(`script failed at step "${current}":`, error);
  process.exit(2);
});

/** Names the step under way. Nothing here waits; a run that is too long stops and says where. */
export function step(name) {
  current = name;
  const elapsed = Number((now() - origin) / 1_000_000n);
  if (elapsed <= LIMIT_MS) return;
  console.error(`stopped after ${elapsed} ms at step "${name}" (limit ${LIMIT_MS} ms)`);
  process.exit(2);
}

const states = new Map();
export function check(name, holds, detail) {
  if (states.has(name)) throw new Error(`Two checks are named ${name}.`);
  states.set(name, holds);
  console.log(`${holds ? "green" : "RED  "} ${name}${holds || !detail ? "" : `\n        ${detail}`}`);
}

/** Something seen today that no check asks for. */
export const note = (text) => console.log(`note  ${text}`);

export function finish() {
  const red = [...states].filter(([, holds]) => !holds).map(([name]) => name);
  console.log(`\n${states.size - red.length} green, ${red.length} red`);
  if (FLAGS.record) writeFileSync(BASELINE, `${JSON.stringify({ red }, null, 2)}\n`);
  if (!FLAGS.record && !FLAGS.baseline) {
    process.exitCode = red.length > 0 ? 1 : 0;
    return;
  }
  const expected = JSON.parse(readFileSync(BASELINE, "utf8")).red;
  const drift = [
    ...red.filter((name) => !expected.includes(name)).map((name) => `now red: ${name}`),
    ...expected.filter((name) => !red.includes(name)).map((name) => `no longer red: ${name}`),
  ];
  console.log(drift.length === 0 ? "same as the recorded baseline" : drift.join("\n"));
  process.exitCode = drift.length === 0 ? 0 : 1;
}
