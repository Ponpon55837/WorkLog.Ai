// node seek.mjs [count=20000]: which lower bound the read of a page's late arrivals starts from, on the start's own schema.
import process from "node:process";
import { build, fork, start } from "./fixture.mjs";
import { base } from "./copy.mjs";

const m = build(Number(process.argv[2] ?? 20000));
const { withReadProbe } = await base("query/read-probe.js");
const top = m.db.prepare("SELECT MAX(receipt_revision) AS top FROM sessions").get().top;
const FORMS = {
  "as written: > 0 first": "s.receipt_revision > 0 AND s.receipt_revision > ?2",
  "the reviewed revision first": "s.receipt_revision > ?2 AND s.receipt_revision > 0",
};
for (const analyzed of [false, true]) {
  const { db, ...x } = fork(m, start);
  if (analyzed) db.exec("ANALYZE");
  for (const [name, bound] of Object.entries(FORMS)) {
    const { value, totals } = withReadProbe(db, () =>
      db.prepare(`SELECT COUNT(*) AS n FROM sessions s INDEXED BY idx_sessions_project_receipt
        WHERE s.project_id = ?1 AND ${bound} AND s.receipt_revision <= ?3`).get(m.projectId, top - 1000, top));
    console.log(`${analyzed ? "with" : "without"} statistics, ${name}: ${value.n} rows, ${totals.vmSteps} steps`);
  }
  x.store.close();
}
process.exit(0);
