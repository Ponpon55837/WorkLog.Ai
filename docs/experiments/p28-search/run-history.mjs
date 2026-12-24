/* node run-history.mjs [--seed N] [--histories N] [--steps N] [--W bits] [--fault name] [--reader-fault name] */
import { parseArgs } from "node:util";
import { History } from "./world.mjs";

const { values } = parseArgs({
  options: { seed: { type: "string", default: "1" }, histories: { type: "string", default: "4" }, steps: { type: "string", default: "250" }, W: { type: "string", default: "3" }, fault: { type: "string" }, "reader-fault": { type: "string" } },
});
const totals = { steps: 0, checks: 0, counts: {}, results: {}, refused: {} };
const started = Date.now();
for (let seed = Number(values.seed); seed < Number(values.seed) + Number(values.histories); seed += 1) {
  const history = new History(seed, { W: Number(values.W), fault: values.fault, readerFault: values["reader-fault"] });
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
  totals.checks += history.checks;
  for (const field of ["counts", "results", "refused"])
    for (const [key, n] of Object.entries(history[field])) totals[field][key] = (totals[field][key] ?? 0) + n;
}
console.log(JSON.stringify({ node: process.version, tz: process.env.TZ ?? "", W: values.W, ms: Date.now() - started, ...totals }));
