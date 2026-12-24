/*
 * node run-history.mjs [--seed N] [--histories N] [--steps N] [--bits 3] [--fault name] [--projection-fault name]
 * The readers against the truth in every state of the projection.
 */
import { parseArgs } from "node:util";
import { ReaderHistory } from "./reader-history.mjs";

const { values } = parseArgs({
  options: {
    seed: { type: "string", default: "1" },
    histories: { type: "string", default: "4" },
    steps: { type: "string", default: "250" },
    bits: { type: "string", default: "48" },
    fault: { type: "string" },
    "projection-fault": { type: "string" },
  },
});
const totals = { steps: 0, counts: {}, results: {}, refused: {} };
const started = Date.now();
for (let seed = Number(values.seed); seed < Number(values.seed) + Number(values.histories); seed += 1) {
  const history = new ReaderHistory(seed, { bits: Number(values.bits), readerFault: values.fault, fault: values["projection-fault"] });
  try {
    for (let i = 0; i < Number(values.steps); i += 1) history.step();
    history.finish();
  } catch (error) {
    console.log(`seed ${seed} step ${history.trace.length}: ${history.trace.slice(-6).join(" > ")}`);
    console.log(String(error.stack).slice(0, 2_500));
    process.exitCode = 1;
    break;
  } finally {
    history.close();
  }
  totals.steps += history.trace.length;
  for (const field of Object.keys(totals).slice(1))
    for (const [key, n] of Object.entries(history[field])) totals[field][key] = (totals[field][key] ?? 0) + n;
}
console.log(JSON.stringify({ tz: process.env.TZ ?? "", bits: values.bits, ms: Date.now() - started, ...totals }));
