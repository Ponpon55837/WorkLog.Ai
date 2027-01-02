import { isMissingProjectRoot, PROJECT_DATA_TABLES } from "@work-intelligence/core";
import type {
  ImportTakenCounts,
  ProjectDataCounts,
  ProjectDataImportPreview,
  ProjectDataTable,
} from "@work-intelligence/core";

export type ImportCountKind = "additions" | "updates" | "keptLocal" | "skipped" | "conflicts";

export interface ImportBreakdownRow {
  table: ProjectDataTable;
  counts: Partial<Record<ImportCountKind, number>>;
}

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

/** The records of one import by what becomes of them; the plan's own counts leave out those that differ (`taken`). */
export function importTotals(
  counts: Record<ImportCountKind, ProjectDataCounts | null>,
  taken: ImportTakenCounts | null | undefined,
): Record<ImportCountKind, number> {
  const planned = (kind: ImportCountKind) => totalCount(counts[kind] ?? {});
  return {
    additions: planned("additions"),
    updates: planned("updates") + (taken?.file ?? 0),
    keptLocal: planned("keptLocal") + (taken ? taken.local + taken.undecided : 0),
    skipped: planned("skipped"),
    conflicts: planned("conflicts"),
  };
}

/** The record types that have a count, in the canonical table order. */
export function countedTables(counts: ProjectDataCounts): TableCount[] {
  return PROJECT_DATA_TABLES.flatMap((table) => (counts[table] ? [{ table, count: counts[table] }] : []));
}

/** A placeholder in the file stands for a project that is gone, so there is no folder to choose for it. */
export function needsFolder(project: ProjectDataImportPreview["selectedProjects"][number]): boolean {
  return project.folderStatus !== "found" && !isMissingProjectRoot(project.sourceRootPath);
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
