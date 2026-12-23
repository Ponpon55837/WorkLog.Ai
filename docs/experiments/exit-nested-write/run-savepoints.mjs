// node docs/experiments/exit-nested-write/run-savepoints.mjs [--candidate <storage dist>]
// The one place outside sqlite-transaction.ts that opens its own SAVEPOINT (stored-time-hashes.ts): does the reason
// the engine rolled the transaction back for still reach the caller?
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromDist, Report } from "./report.mjs";

const { WorkIntelligenceStore } = await fromDist("index.js");
const { carryTimeHashesOverRespelling } = await fromDist("stored-time-hashes.js");
const { runImmediateTransaction } = await fromDist("sqlite-transaction.js");
const report = new Report("savepoints");
const folder = mkdtempSync(join(tmpdir(), "wi-nested-savepoints-"));
let db;
try {
  const store = new WorkIntelligenceStore(join(folder, "data.db"));
  const project = store.addProject("Synthetic orchard", folder);
  store.close();
  db = new DatabaseSync(join(folder, "data.db"));
  /** The value the carrier writes back is `value`; the disk has no page left when `full`. */
  const carry = (value, full) => {
    const { page_count: pages } = db.prepare("PRAGMA page_count").get();
    if (full) db.exec(`PRAGMA max_page_count = ${pages}`);
    try {
      runImmediateTransaction(db, () =>
        carryTimeHashesOverRespelling(db, () => ["synthetic"], [
          { table: "projects", id: project.id, column: "name", value },
        ]),
      );
      return "returned";
    } catch (error) {
      return error.message;
    } finally {
      db.exec("PRAGMA max_page_count = 1073741823");
    }
  };
  // Without the savepoint's statements, the same write under the same limit: the reason a caller should see.
  const direct = () => {
    db.exec(`PRAGMA max_page_count = ${db.prepare("PRAGMA page_count").get().page_count}`);
    try {
      runImmediateTransaction(db, () => db.prepare("UPDATE projects SET name = ?").run("x".repeat(4_000_000)));
      return "returned";
    } catch (error) {
      return error.message;
    } finally {
      db.exec("PRAGMA max_page_count = 1073741823");
    }
  };
  const plain = carry("Synthetic", false);
  report.check("carry_time_hashes: with room it returns", plain === "returned", plain);
  const wanted = direct();
  report.check("the same write without the savepoint names the full disk", /full/.test(wanted), wanted);
  const seen = carry("x".repeat(4_000_000), true);
  report.check(
    "carry_time_hashes: a full disk is the error thrown",
    seen === wanted,
    `  expected ${wanted}\n  seen     ${seen}`,
  );
  const { name } = db.prepare("SELECT name FROM projects").get();
  report.check("carry_time_hashes: nothing is written", name === "Synthetic orchard", name.slice(0, 40));
} finally {
  db?.close();
  rmSync(folder, { recursive: true, force: true });
}
report.finish();
