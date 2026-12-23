import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow, ProjectDataTable } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { LOCAL_DERIVED_FIELDS } from "../../packages/storage/src/project-data-transfer.js";
import { VERSION_TIME_FIELDS, versionRank } from "../../packages/storage/src/version-rank.js";

export const RANKED_TABLES = Object.keys(VERSION_TIME_FIELDS) as ProjectDataTable[];

/** Portable columns the version time does not order, each with what orders them instead. */
export const ORDERED_ELSEWHERE: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // A decision's words and place follow its Session's version (project-data-decision-sets).
  session_decisions: ["position", "text", "origin", "retired_at"],
  // An item's words and place are its Session's list: a write that changes them advances the Session (`compareRanks`).
  // An import can also move a row behind the list with its Session unchanged; no public write checked here does.
  outstanding_items: ["position", "text", "retired_at"],
  // The check position and its label move by what the file vouches for (knowledge-page-import), not by version time.
  knowledge_pages: ["checked_through_session_id", "covered_through_completed_at", "covered_through_session_id"],
};

export type RankedSnapshot = Map<ProjectDataTable, Map<string, ProjectDataRow>>;

/** What an export carries and another machine's copy is compared by: the columns of the export list, not this machine's own. */
function portableColumns(table: ProjectDataTable): string[] {
  const skipped = [...(LOCAL_DERIVED_FIELDS[table] ?? []), ...(ORDERED_ELSEWHERE[table] ?? []), "id"];
  return projectDataExportTableColumns[table].filter((column) => !skipped.includes(column));
}

export function snapshotRanked(db: DatabaseSync): RankedSnapshot {
  return new Map(
    RANKED_TABLES.map((table) => {
      const rows = db
        .prepare(`SELECT ${projectDataExportTableColumns[table].join(", ")} FROM ${table}`)
        .all() as ProjectDataRow[];
      return [table, new Map(rows.map((row) => [String(row.id), row]))];
    }),
  );
}

/** The rows that changed a portable column, and among them those that did not rank above what they replaced. */
export function compareRanks(before: RankedSnapshot, after: RankedSnapshot) {
  const changed: ProjectDataTable[] = [];
  const violations: string[] = [];
  for (const table of RANKED_TABLES) {
    for (const [id, previous] of before.get(table)!) {
      const next = after.get(table)!.get(id);
      if (!next) continue;
      if (
        table === "outstanding_items" &&
        ORDERED_ELSEWHERE[table]!.some((column) => previous[column] !== next[column])
      ) {
        const session = (snapshot: RankedSnapshot) => snapshot.get("sessions")!.get(String(next.source_session_id))!;
        if (!(versionRank("sessions", session(after))! > versionRank("sessions", session(before))!)) {
          violations.push("outstanding_items moved without its Session");
        }
      }
      const columns = portableColumns(table).filter((column) => previous[column] !== next[column]);
      if (columns.length === 0) {
        if (table === "outstanding_items" && ORDERED_ELSEWHERE[table]!.some((c) => previous[c] !== next[c]))
          changed.push(table);
        continue;
      }
      changed.push(table);
      if (!(versionRank(table, next)! > versionRank(table, previous)!)) {
        violations.push(`${table} ${columns.join(",")}`);
      }
    }
  }
  return { changed, violations };
}
