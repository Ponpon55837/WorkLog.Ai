// The p20-record-refs reference projection, fed by `record_changes` in place of its own TEMP triggers.
import process from "node:process";
import { Driver as ReferenceDriver } from "../p20-record-refs/reference-driver.mjs";
import { counterOf, withoutEntries } from "./rebuild.mjs";

/** Queue entity type -> the owner table the reference projection derives from. */
const OWNER_OF = {
  knowledge: "knowledge",
  knowledge_page: "knowledge_pages",
  report: "report_summaries",
  candidate: "knowledge_candidates",
  feedback: "knowledge_feedback",
  outstanding_item: "outstanding_items",
  item_event: "outstanding_item_events",
  cleanup_evidence: "outstanding_cleanup_proposal_evidence",
  session_link: "session_links",
};

export class Driver extends ReferenceDriver {
  name = "queue";
  #seen;

  constructor() {
    super();
    const db = this.world.db;
    for (const table of Object.values(OWNER_OF))
      for (const event of ["INSERT", "UPDATE", "DELETE"]) db.exec(`DROP TRIGGER temp.refs_${table}_${event}`);
    withoutEntries(db, (process.env.WITHOUT ?? "").split(",").filter(Boolean));
    this.#seen = counterOf(db);
  }

  static open() {
    return new Driver();
  }

  step(limit) {
    this.#mark();
    return super.step(limit);
  }

  snapshot() {
    this.#mark();
    return super.snapshot();
  }

  #mark() {
    const db = this.world.db;
    const rows = db
      .prepare("SELECT entity_type, entity_id, revision FROM record_changes WHERE revision > ? ORDER BY revision")
      .all(this.#seen);
    const mark = db.prepare("INSERT OR IGNORE INTO ref_dirty (owner, key) VALUES (?, ?)");
    for (const row of rows) {
      if (OWNER_OF[row.entity_type]) mark.run(OWNER_OF[row.entity_type], row.entity_id);
      this.#seen = row.revision;
    }
  }
}
