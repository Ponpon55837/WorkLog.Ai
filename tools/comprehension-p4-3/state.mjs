// What a subject's database holds, as the plain values the graders compare.
import { DatabaseSync } from "node:sqlite";

const parsed = (text) => {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
};

/** Columns a tree's schema may not have yet are read as absent. */
export function stateOf(database) {
  const db = new DatabaseSync(database);
  const all = (table) => db.prepare(`SELECT * FROM ${table}`).all();
  try {
    const items = all("outstanding_items");
    const textOf = (id) => items.find((item) => item.id === id)?.text;
    return {
      sessions: all("sessions").map((row) => ({
        id: row.id,
        summary: parsed(row.work_summary_json),
        voided: row.voided_at !== null,
        key: row.idempotency_key,
        verification: parsed(row.verification_json),
        checkout: row.checkout,
      })),
      items: items.map(({ text, status }) => ({ text, status })),
      links: all("session_links")
        .filter((row) => !row.removed_at)
        .map((row) => ({ pair: [row.session_id, row.related_session_id], relation: row.relation })),
      decisions: all("session_decisions")
        .filter((row) => !row.retired_at)
        .map((row) => ({ text: row.text, origin: row.origin, left: (parsed(row.left_json)?.items ?? []).map(textOf) })),
      backfills: all("metadata_backfill_requests").map(({ status }) => status),
      pages: all("knowledge_pages").map((row) => ({ title: row.title, sections: parsed(row.sections_json) ?? [] })),
      knowledge: all("knowledge").map((row) => ({ title: row.title, appliesTo: parsed(row.applies_to_json) ?? [] })),
      reports: all("report_summaries").length,
      reportRequests: all("report_synthesis_requests").map(({ id, status }) => ({ id, status })),
    };
  } finally {
    db.close();
  }
}
