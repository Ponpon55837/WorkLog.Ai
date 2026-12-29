import { VERSIONED_TABLES, type ProjectDataRow, type VersionedTable } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { versionRank } from "../../packages/storage/src/version-rank.js";

/** One author for every row: whoever has the larger count has seen all the other did. */
const AUTHOR = "in-one-line";
/** A decision is changed by its reviews and by the lists of its Session, which are two lines. */
const REVIEWS = "of-a-review";

const timeOf = (table: VersionedTable, row: object) => Math.max(1, versionRank(table, row as ProjectDataRow)!);

/** The counts of a file's row after more changes by whoever changed it: for files that a test edits by hand. */
export function countedUp(row: ProjectDataRow, changes = 1): string {
  const counts = JSON.parse(String(row.vv)) as Record<string, number>;
  return JSON.stringify(Object.fromEntries(Object.entries(counts).map(([author, n]) => [author, n + changes])));
}

/**
 * Counts the changes of every row by its time, as if one computer had made both copies: the later one was then made
 * knowing the earlier. For fixtures that write the rows of two computers by hand and test what follows from the order.
 */
export const countByTime = (...stores: readonly WorkIntelligenceStore[]) => countTablesByTime(VERSIONED_TABLES, stores);

/** The same for the rows of some tables; those of the others keep their real counts. */
export function countTablesByTime(tables: readonly VersionedTable[], stores: readonly WorkIntelligenceStore[]): void {
  for (const { databaseHandle: db } of stores) {
    const session = db.prepare("SELECT * FROM sessions WHERE id = ?");
    for (const table of tables) {
      // Two links are told apart by who decided them, not by one line of changes.
      if (table === "session_links") continue;
      const count = db.prepare(`UPDATE ${table} SET vv = @vv WHERE id = @id AND vv <> @vv`);
      for (const row of db.prepare(`SELECT * FROM ${table}`).all()) {
        const time = timeOf(table, row);
        const vv =
          table === "session_decisions"
            ? { [AUTHOR]: timeOf("sessions", session.get(row.session_id!)!), [REVIEWS]: time }
            : { [AUTHOR]: time };
        count.run({ vv: JSON.stringify(vv), id: row.id! });
      }
    }
  }
}
