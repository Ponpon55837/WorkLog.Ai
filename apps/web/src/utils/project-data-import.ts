import { PROJECT_DATA_TABLES } from "@work-intelligence/core";
import type { ProjectDataCounts, ProjectDataImportPreview, ProjectDataTable } from "@work-intelligence/core";

export type ImportCountKind = "additions" | "updates" | "keptLocal" | "skipped" | "conflicts";

export interface ImportBreakdownRow {
  table: ProjectDataTable;
  counts: Partial<Record<ImportCountKind, number>>;
}

export const importCountKinds: readonly ImportCountKind[] = [
  "additions",
  "updates",
  "keptLocal",
  "skipped",
  "conflicts",
];

const REQUEST_TABLES: readonly ProjectDataTable[] = [
  "metadata_backfill_requests",
  "agent_review_requests",
  "outstanding_cleanup_requests",
  "knowledge_candidate_requests",
  "report_synthesis_requests",
];

/** How many requests of the file are still open where it was written, so the import leaves them there. */
export function openRequestCount(preview: ProjectDataImportPreview): number {
  return REQUEST_TABLES.reduce((total, table) => total + (preview.openRequestsNotCarried?.[table] ?? 0), 0);
}

export function totalCount(counts: ProjectDataCounts): number {
  return Object.values(counts).reduce((total, count) => total + (count ?? 0), 0);
}

/** One row per record type that appears in any count, in the canonical table order. */
export function importBreakdown(preview: ProjectDataImportPreview): ImportBreakdownRow[] {
  const rows: ImportBreakdownRow[] = [];
  for (const table of PROJECT_DATA_TABLES) {
    const counts: ImportBreakdownRow["counts"] = {};
    for (const kind of importCountKinds) {
      const count = preview[kind][table] ?? 0;
      if (count > 0) counts[kind] = count;
    }
    if (Object.keys(counts).length > 0) rows.push({ table, counts });
  }
  return rows;
}

/** Rows deleted on this computer when they are the only reason nothing imports, else 0. */
export function deletedOnlyConflictCount(preview: ProjectDataImportPreview): number {
  if (preview.writesData || preview.conflictGroups.length === 0) return 0;
  if (!preview.conflictGroups.every((group) => group.category === "deleted" || group.category === "dependency"))
    return 0;
  return preview.conflictGroups.reduce((total, group) => total + (group.category === "deleted" ? group.count : 0), 0);
}
