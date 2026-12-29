import { PROJECT_DATA_TABLES } from "@work-intelligence/core";
import type { ProjectDataCounts, ProjectDataImportPreview, ProjectDataTable } from "@work-intelligence/core";

export type ImportCountKind = "additions" | "updates" | "keptLocal" | "skipped" | "conflicts";

export interface ImportBreakdownRow {
  table: ProjectDataTable;
  counts: Partial<Record<ImportCountKind, number>>;
}

/** What a preview and the result of an import both say. */
type ImportAnswer = Pick<ProjectDataImportPreview, "selectedProjects" | "conflictGroups">;

interface TableCount {
  table: ProjectDataTable;
  count: number;
}

export const importCountKinds: readonly ImportCountKind[] = [
  "additions",
  "updates",
  "keptLocal",
  "skipped",
  "conflicts",
];

export function totalCount(counts: ProjectDataCounts): number {
  return Object.values(counts).reduce((total, count) => total + (count ?? 0), 0);
}

/** The record types that have a count, in the canonical table order. */
export function countedTables(counts: ProjectDataCounts): TableCount[] {
  return PROJECT_DATA_TABLES.flatMap((table) => (counts[table] ? [{ table, count: counts[table] }] : []));
}

/** `null` when the counts were not recorded, which is not the same as zero. */
export function recordedTotal(counts: ProjectDataCounts | null): number | null {
  return counts ? totalCount(counts) : null;
}

/** One row per record type that appears in any count, in the canonical table order. */
export function importBreakdown(
  source: Partial<Record<ImportCountKind, ProjectDataCounts | null>>,
): ImportBreakdownRow[] {
  const rows: ImportBreakdownRow[] = [];
  for (const table of PROJECT_DATA_TABLES) {
    const counts: ImportBreakdownRow["counts"] = {};
    for (const kind of importCountKinds) {
      const count = source[kind]?.[table] ?? 0;
      if (count > 0) counts[kind] = count;
    }
    if (Object.keys(counts).length > 0) rows.push({ table, counts });
  }
  return rows;
}

/** Whether rows deleted on this computer are the only reason nothing imports. */
export function onlyDeletedStaysOut(preview: ProjectDataImportPreview): boolean {
  if (preview.writesData || !hasDeletedRows(preview)) return false;
  return preview.conflictGroups.every(({ category }) => category === "deleted" || category === "dependency");
}

/** Whether the conflict counts of the answer include rows deleted on this computer. */
export function hasDeletedRows({ conflictGroups }: ImportAnswer): boolean {
  return conflictGroups.some(({ category }) => category === "deleted");
}

/**
 * The Sessions and Knowledge pages left out because each was deleted by itself. `null` while a project deleted here is
 * left out too: the answer counts the rows that went with it in the same group.
 */
export function deletedAlone({ selectedProjects, conflictGroups }: ImportAnswer): TableCount[] | null {
  if (selectedProjects.some(({ deletedHere }) => deletedHere)) return null;
  return conflictGroups.flatMap(({ category, table, count }) =>
    category === "deleted" && (table === "sessions" || table === "knowledge_pages") ? [{ table, count }] : [],
  );
}
