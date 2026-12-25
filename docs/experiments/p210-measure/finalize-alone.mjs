// The baseline of question 3's writer: finalize with nothing else running, on a prepared copy.
//   node finalize-alone.mjs <workDir> <XS|M|L> <current|cleared> [count=5]
// `cleared` drops the projections' state rows first, as at the start of a rebuild. `writeMs` is the part of a finalize
// spent inside its write transactions; the rest reads.
import { performance } from "node:perf_hooks";
import { copyOf, CORES, median, round, storage, TIER_SESSIONS } from "./lib.mjs";
import { listeners } from "./lock-probe.mjs";

const [work, tier, state, count = "5"] = process.argv.slice(2);
const store = new storage.WorkIntelligenceStore(copyOf(work, tier));
const db = store.databaseHandle;
if (state === "cleared") db.exec("DELETE FROM projection_state");
const root = db.prepare("SELECT root_path FROM projects LIMIT 1").get().root_path;
let inWrite = 0;
listeners.push(({ kind, ms }) => {
  if (kind === "write") inWrite += ms;
});
const took = [];
const held = [];
for (let index = 0; index < Number(count); index += 1) {
  inWrite = 0;
  const started = performance.now();
  store.finalizeSession({
    projectRoot: root, idempotencyKey: `alone-${index}`, title: `Writer ${index}`, summary: "Synthetic writer.",
    changedFiles: [`src/writer/${index}.ts`], verification: { status: "passed" }, git: { branch: "synthetic" },
    workSummary: { outcomes: ["x"], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  took.push(performance.now() - started);
  held.push(inWrite);
}
store.close();
console.log(
  JSON.stringify({
    cores: CORES, tier, sessions: TIER_SESSIONS[tier], state, count: took.length,
    finalizeMs: { median: round(median(took)), max: round(Math.max(...took)) },
    writeMs: { median: round(median(held)), max: round(Math.max(...held)) },
  }),
);
