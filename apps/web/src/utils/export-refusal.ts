import { PROJECT_DATA_TABLES } from "@work-intelligence/core";
import type { ProjectDataCounts, ProjectDataTable } from "@work-intelligence/core";
import type { ApiError } from "../api/client";
import { t } from "../i18n";
import { projectDataTableLabels } from "./labels";
import { countedTables, totalCount } from "./project-data-import";

const tableNames: ReadonlySet<unknown> = new Set(PROJECT_DATA_TABLES);

function isProjectDataTable(value: unknown): value is ProjectDataTable {
  return tableNames.has(value);
}

/** The rows that stopped the export by record type; `null` when any of them is of a type this page has no name for. */
function incompleteCounts(details: unknown): ProjectDataCounts | null {
  const rows = (details as { incomplete?: unknown } | null | undefined)?.incomplete;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const counts: ProjectDataCounts = {};
  for (const row of rows as Array<{ table?: unknown; count?: unknown } | null>) {
    if (!isProjectDataTable(row?.table) || typeof row.count !== "number") return null;
    counts[row.table] = row.count;
  }
  return counts;
}

/** Why the API refused an export, with the names of the record types where its own sentence has table names. */
export function exportRefusalText(error: ApiError): string {
  const counts = error.code === "export_incomplete" ? incompleteCounts(error.details) : null;
  if (!counts) return error.message;
  return t("projectExport.incomplete", {
    count: totalCount(counts),
    kinds: countedTables(counts)
      .map(({ table, count }) => t("projectExport.incompleteKind", { name: projectDataTableLabels[table], count }))
      .join(t("common.listSeparator")),
  });
}
