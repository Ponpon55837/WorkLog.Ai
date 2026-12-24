/* node run-history.mjs [--seed N] [--histories N] [--steps N] [--bits 3] [--fault name] : prototype against truth. */
import { parseArgs } from "node:util";
import { History } from "./world.mjs";

const { values } = parseArgs({
  options: {
    seed: { type: "string", default: "1" },
    histories: { type: "string", default: "10" },
    steps: { type: "string", default: "250" },
    bits: { type: "string", default: "48" },
    fault: { type: "string" },
  },
});
const totals = { steps: 0, checks: 0, imported: 0, counts: {}, refused: {} };
const started = Date.now();
for (let seed = Number(values.seed); seed < Number(values.seed) + Number(values.histories); seed += 1) {
  const history = new History(seed, { bits: Number(values.bits), fault: values.fault });
  try {
    for (let i = 0; i < Number(values.steps); i += 1) history.step();
    history.finish();
  } catch (error) {
    console.log(`seed ${seed} step ${history.trace.length}: ${history.trace.slice(-6).join(" > ")}`);
    console.log(String(error.stack).slice(0, 3_000));
    process.exitCode = 1;
    break;
  } finally {
    history.close();
  }
  totals.steps += history.trace.length;
  totals.checks += history.checks;
  totals.imported += history.imported ?? 0;
  for (const field of ["counts", "refused"])
    for (const [key, n] of Object.entries(history[field])) totals[field][key] = (totals[field][key] ?? 0) + n;
}
console.log(JSON.stringify({ tz: process.env.TZ ?? "", bits: values.bits, ms: Date.now() - started, ...totals }));
