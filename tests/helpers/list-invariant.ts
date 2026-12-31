import type { DatabaseSync } from "node:sqlite";
import { listedWords, summaryList } from "../../packages/storage/src/summary-lists.js";

interface Row {
  id: string;
  sessionId: string;
  position: number;
  text: string;
  retiredAt: string | null;
}

/**
 * Where the items table and the lists disagree, per Session: the listed rows are exactly the items of the list, one at
 * each place with its words, and the retired rows stand behind the list, no two at one place.
 */
export function listViolations(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      "SELECT id, source_session_id AS sessionId, position, text, retired_at AS retiredAt FROM outstanding_items",
    )
    .all() as unknown as Row[];
  const sessions = db.prepare("SELECT id, work_summary_json AS summary FROM sessions").all() as Array<{
    id: string;
    summary: string | null;
  }>;
  return sessions.flatMap(({ id, summary }) => {
    const own = rows.filter((row) => row.sessionId === id);
    const listed = own.filter((row) => row.retiredAt === null);
    // A summary nobody can read disagrees with no row.
    const items = summaryList(summary, "nextSteps") ?? listedWords(listed);
    const retired = own.filter((row) => row.retiredAt !== null).map((row) => row.position);
    const found: string[] = [];
    if (listed.length !== items.length) found.push(`${id}: ${listed.length} listed rows, ${items.length} items`);
    items.forEach((text, position) => {
      const at = listed.filter((row) => row.position === position);
      if (at.length !== 1 || at[0]!.text !== text) found.push(`${id}: place ${position}`);
    });
    if (retired.some((position) => position < items.length)) found.push(`${id}: a retired row inside the list`);
    if (new Set(retired).size !== retired.length) found.push(`${id}: retired rows share a place`);
    return found;
  });
}
