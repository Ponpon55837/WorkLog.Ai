// How every script here answers: one line per check, and an exit code.
//   0 every check is green    1 some check is red    2 the script itself failed or ran too long
// --baseline: 0 when the red checks are exactly the ones baseline.json records. --record: writes them there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { URL } from "node:url";
import { parseArgs } from "node:util";

const BASELINE = new URL("./baseline.json", import.meta.url);
const LIMIT_MS = 58_000;

export const { values: FLAGS } = parseArgs({
  options: {
    baseline: { type: "boolean" },
    record: { type: "boolean" },
    old: { type: "string" },
    samples: { type: "string" },
    verbose: { type: "boolean" },
  },
});

const running = new Set();
const cleanups = [];

/** Runs when the script ends, however it ends: children are stopped before their folders are removed. */
export const onExit = (cleanup) => cleanups.push(cleanup);
process.on("exit", () => {
  for (const cleanup of cleanups.reverse()) cleanup();
});

function stop(message, error) {
  console.error(message, error ?? "");
  process.exit(2);
}
process.on("uncaughtException", (error) => stop(`script failed at: ${[...running].join("; ") || "(start)"}`, error));
process.on("unhandledRejection", (error) => stop(`script failed at: ${[...running].join("; ") || "(start)"}`, error));
setTimeout(() => stop(`stopped after ${LIMIT_MS} ms at: ${[...running].join("; ")}`), LIMIT_MS).unref();

/** Awaits `work` for at most `limit` ms; a step that hangs is named and ends the script. */
export async function step(name, work, limit = 20_000) {
  running.add(name);
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer after ${limit} ms: ${name}`)), limit);
  });
  try {
    return await Promise.race([work(), late]);
  } finally {
    clearTimeout(timer);
    running.delete(name);
  }
}

/** Runs `work` over the items, `width` at a time. */
export async function each(items, width, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (queue.length > 0) await work(queue.shift());
    }),
  );
}

export class Report {
  #script;
  #checks = new Map();

  constructor(script) {
    this.#script = script;
  }

  /** `breaches` is a list; the check holds when it is empty. */
  check(name, breaches, covered = 1) {
    if (this.#checks.has(name)) throw new Error(`Two checks are named ${name}.`);
    const holds = breaches.length === 0 && covered > 0;
    this.#checks.set(name, holds);
    console.log(`${holds ? "green" : "RED  "} ${name} (${covered} judged)`);
    const shown = FLAGS.verbose ? breaches : breaches.slice(0, 4);
    for (const breach of shown) console.log(`        ${typeof breach === "string" ? breach : JSON.stringify(breach)}`);
    if (breaches.length > shown.length) console.log(`        … ${breaches.length - shown.length} more (--verbose)`);
    if (covered === 0) console.log("        nothing was judged");
  }

  finish() {
    const red = [...this.#checks].filter(([, holds]) => !holds).map(([name]) => name);
    console.log(`\n${this.#checks.size - red.length} green, ${red.length} red`);
    process.exitCode = red.length > 0 ? 1 : 0;
    if (!FLAGS.baseline && !FLAGS.record) return;
    const recorded = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
    if (FLAGS.record) {
      recorded[this.#script] = red;
      const sorted = Object.fromEntries(Object.entries(recorded).sort(([a], [b]) => (a < b ? -1 : 1)));
      writeFileSync(BASELINE, `${JSON.stringify(sorted, null, 2)}\n`);
      process.exitCode = 0;
      return;
    }
    const known = recorded[this.#script];
    if (!known) throw new Error(`baseline.json has no record of ${this.#script}.`);
    const drift = [
      ...red.filter((name) => !known.includes(name)).map((name) => `now red: ${name}`),
      ...known.filter((name) => !red.includes(name)).map((name) => `no longer red: ${name}`),
    ];
    console.log(drift.length > 0 ? drift.join("\n") : "same as the recorded baseline");
    process.exitCode = drift.length > 0 ? 1 : 0;
  }
}
