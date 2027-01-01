import {
  VERSIONED_TABLES,
  withoutFirstCodes,
  type ProjectDataCarriedTable,
  type ProjectDataRow,
  type ProjectDataTable,
  type VersionedTable,
} from "@work-intelligence/core";
import { drawnByPlace, finalizeDiagramKeys } from "./finalize-drawings.js";
import { firstVersion } from "./first-versions.js";
import { leftActive } from "./knowledge-forks.js";
import { hydrateRow } from "./project-data-spill.js";
import { listedOrigins, sessionParts } from "./session-content.js";
import { rankSuccessor } from "./version-rank.js";

type FileTables = Readonly<Record<ProjectDataCarriedTable, readonly ProjectDataRow[]>>;

/** The rows by the value of one column, in the order they come. */
export function rowsBy(rows: readonly ProjectDataRow[], column: string): Map<string, ProjectDataRow[]> {
  const groups = new Map<string, ProjectDataRow[]>();
  for (const row of rows) {
    const key = String(row[column]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** What each Session of a file says beside its columns; `read` gives its decisions as they are compared. */
export function filePartsOf(
  tables: FileTables,
  read = (decisions: readonly ProjectDataRow[]) => decisions,
): (session: ProjectDataRow, drawn?: readonly ProjectDataRow[]) => string {
  const drawings = rowsBy(tables.session_diagrams, "session_id");
  const decisions = rowsBy(tables.session_decisions, "session_id");
  return (session, drawn = (drawings.get(String(session.id)) ?? []).map(hydrateRow)) =>
    sessionParts(
      drawnByPlace(String(session.idempotency_key), drawn),
      listedOrigins(session, read(decisions.get(String(session.id)) ?? [])),
    );
}

/** Whether the rules here changed the text of a row, or of a drawing its Session was finalized with. */
export function maskedRowsOf(
  tables: FileTables,
  wasMasked: (table: ProjectDataTable, row: ProjectDataRow) => boolean,
): (table: ProjectDataTable, row: ProjectDataRow) => boolean {
  const drawings = tables.session_diagrams.filter((row) => wasMasked("session_diagrams", row));
  const keys = new Set(drawings.map((row) => `${String(row.session_id)} ${String(row.idempotency_key)}`));
  return (table, row) =>
    wasMasked(table, row) ||
    (table === "sessions" &&
      keys.size > 0 &&
      finalizeDiagramKeys(String(row.idempotency_key)).some((key) => keys.has(`${String(row.id)} ${key}`)));
}

/**
 * Gives the rows of a file the counts they are compared by, each row being as its computer has it after the upgrade:
 *
 *   a counted row        its counts
 *   an uncounted one     its first count, the same one the upgrade gives it there
 *   one masked here      its counts without the codes of what it said, or the first count of what is left of it
 *
 * A mask is nobody's change, so it counts none: one more would replace the words on the computer that wrote them.
 */
export function countFileRows(
  rows: Record<ProjectDataCarriedTable, ProjectDataRow[]>,
  tables: FileTables,
  isMasked: (table: VersionedTable, row: ProjectDataRow) => boolean,
): void {
  const superseded = new Set(leftActive(rows.knowledge.filter(({ vv }) => typeof vv !== "string")));
  rows.knowledge = rows.knowledge.map((row) =>
    superseded.has(row) ? { ...row, status: "archived", updated_at: rankSuccessor("knowledge", row) } : row,
  );
  const partsOf = filePartsOf(tables);
  for (const table of VERSIONED_TABLES) {
    rows[table] = rows[table].map((row) => {
      const counted = typeof row.vv === "string" ? row.vv : undefined;
      const kept = counted && isMasked(table, row) ? withoutFirstCodes(counted) : counted;
      if (kept) return kept === counted ? row : { ...row, vv: kept };
      return { ...row, vv: firstVersion(table, hydrateRow(row), table === "sessions" ? partsOf(row) : undefined) };
    });
  }
}
