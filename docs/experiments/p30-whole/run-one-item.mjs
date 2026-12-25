// node run-one-item.mjs [wrong version]: VM steps to read one item's state as its reports grow, half of them contradictions that stand.
import process from "node:process";
import { wired } from "./copy.mjs";
import { Machine, must, tick } from "./machine.mjs";

if (process.argv[2]) globalThis.p30Mutant = process.argv[2];
const { derivedColumn } = await wired("p30-feedback.js");
const { withReadProbe } = await wired("query/read-probe.js");
const steps = [];
for (const reports of [50, 100, 200, 400]) {
  const m = new Machine().addProject();
  const rule = m.rule();
  const say = (kind) => {
    tick();
    const sessionId = m.session();
    must(m.store.updateSessionMetadata({ sessionId, [`${kind}KnowledgeIds`]: [rule] }), "updated");
  };
  for (let n = 0; n < reports / 2; n += 1) say("applied");
  for (let n = 0; n < reports / 2; n += 1) say("contradicted");
  const sql = `SELECT ${derivedColumn("k", "review_json")} AS review FROM knowledge k WHERE k.id = ?`;
  let review;
  const { totals } = withReadProbe(m.db, () => (review = m.db.prepare(sql).get(rule).review));
  if (!review) throw new Error("RED: a standing contradiction is not in doubt");
  steps.push(totals.vmSteps);
  console.log(`${reports} reports: ${totals.vmSteps} steps`);
  m.close();
}
const growth = steps.at(-1) / steps.at(-2);
console.log(growth < 2.5 ? `GREEN: ${growth.toFixed(2)} times for twice the reports` : `RED: ${growth.toFixed(2)} times for twice the reports`);
process.exitCode = growth < 2.5 ? 0 : 1;
