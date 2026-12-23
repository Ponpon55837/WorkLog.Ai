// node docs/experiments/exit-open-requests/run-consolidation.mjs
// Which open request an upgrade should keep, and how it should close the others: what the Agent that holds a requestId
// and the user see from the product after each choice. The table compares; the checks are what the proposed choice needs.
import { CONSOLIDATIONS, openRow, RECOMMENDED } from "./index.mjs";
import { at, Report } from "./report.mjs";
import { isOpen } from "./truth.mjs";
import { insertRow, setClock, twoMachines, withoutOpenIndex } from "./world.mjs";

const NOON = Date.UTC(2030, 0, 1, 12);
const time = (minute) => new Date(NOON + minute * 60_000).toISOString();
const request = (id, project, asked, read) => ({
  ...openRow(id, project, { status: read === null ? "pending" : "processing" }),
  requestedAt: time(asked),
  startedAt: read === null ? null : time(read),
});

/** Two open requests of one scope as an older version left them; the upgrade runs at minute 60. */
const STATES = {
  "an Agent works on the older one, the user asked again": (project) => [
    request("older", project, 1, 50),
    request("newer", project, 55, null),
  ],
  "the older one went silent 40 minutes ago, the user asked again": (project) => [
    request("older", project, 1, 20),
    request("newer", project, 55, null),
  ],
};

function look(state, policy, timeOutFirst) {
  setClock(NOON);
  const { a: machine, b: other } = twoMachines();
  other.close();
  withoutOpenIndex(machine.db);
  const project = machine.projects.p1.id;
  const session = machine.session("p1");
  for (const row of STATES[state](project)) insertRow(machine.db, row, JSON.stringify([session]));
  setClock(NOON + 60 * 60_000);
  if (timeOutFirst) machine.timeOut();
  machine.db.exec(CONSOLIDATIONS[policy]);
  const attention = machine.store.getAttention({}).items.filter((item) => item.kind === "backfill");
  const kept = machine.rows().find(isOpen)?.id;
  const shown = attention.map((item) => `${item.sourceId ?? item.id} ${item.reason}`).join(", ") || "nothing";
  const answer = machine.apply("older", [session]);
  const wrote = answer.outcome === "backfill_applied" && answer.updated.length === 1;
  machine.close();
  return { kept: kept ?? "none", agent: wrote ? `written, request ${answer.request.status}` : answer.outcome, shown };
}

const report = new Report("consolidation");
const seen = new Map();
for (const state of Object.keys(STATES)) {
  console.log(`\n${state}`);
  for (const policy of Object.keys(CONSOLIDATIONS)) {
    at(`${state}: ${policy}`);
    const found = look(state, policy, true);
    seen.set(`${state}: ${policy}`, found);
    console.log(
      `  ${policy.padEnd(37)} open: ${found.kept}; the Agent of "older": ${found.agent}; attention: ${found.shown}`,
    );
  }
}
const [working, silent] = Object.keys(STATES);
const late = look(silent, RECOMMENDED, false);
console.log(`  without the time-outs first            open: ${late.kept}; attention: ${late.shown}\n`);

const chosen = seen.get(`${working}: ${RECOMMENDED}`);
report.check("the request an Agent works on stays open", chosen.kept === "older", chosen);
report.check("its Agent's work is written and completes it", chosen.agent === "written, request completed", chosen);
report.check(
  "attention names the open request, not the one the upgrade closed",
  chosen.shown.startsWith("older"),
  chosen,
);
const fresh = seen.get(`${silent}: ${RECOMMENDED}`);
report.check("a silent request is not kept over a fresh one", fresh.kept === "newer", fresh);
report.check("which needs the time-outs to run first", late.kept === "none", late);
report.finish();
