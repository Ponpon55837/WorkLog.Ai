/*
 * The late-arrivals statement of one page alone, per Session row it passes, at three cache sizes: what makes a row dearer
 * in the larger file. `node row-cost.mjs --work=<directory> --tier=M`
 */
import console from "node:console";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { median, work } from "./lib.mjs";

for (const mib of [2, 16, 256]) {
  const db = new DatabaseSync(join(work, "new.sqlite"), { readOnly: true });
  db.exec(`PRAGMA cache_size = -${mib * 1024}`);
  const { id, n } = db.prepare("SELECT project_id AS id, COUNT(*) AS n FROM sessions GROUP BY 1 ORDER BY n DESC LIMIT 1").get();
  const statement = db.prepare(`SELECT s.id FROM sessions s INDEXED BY idx_sessions_project_receipt
    WHERE s.project_id = ? AND s.receipt_revision > 0 AND s.voided_at IS NULL
      AND COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress' AND s.completed_at <= ''`);
  const samples = [];
  for (let run = 0; run < 21; run += 1) {
    const begun = performance.now();
    statement.all(id);
    if (run > 0) samples.push(performance.now() - begun);
  }
  console.log(`cache ${mib} MiB: ${median(samples).toFixed(2)} ms for ${n} rows, ${((median(samples) * 1000) / n).toFixed(2)} µs a row`);
  db.close();
}
