// The export file 1.7 wrote of a database, made from the database's rows: for a sample no release is run on.
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { PROJECT_DATA_LEGACY_COLUMNS, projectDataExportTableColumns } from "../../packages/schema/src/index.js";

export const columnsOf = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((column) => column.name);

/** The rows a 1.7 export of `db` holds: each exported column the schema has, by ID; format 1. */
export function exportOf17(db: DatabaseSync): ProjectDataExport {
  const tables = Object.fromEntries(
    Object.entries(projectDataExportTableColumns).map(([table, exported]) => {
      const present = columnsOf(db, table);
      const legacy = PROJECT_DATA_LEGACY_COLUMNS[table as keyof typeof PROJECT_DATA_LEGACY_COLUMNS] ?? [];
      const columns = [...exported, ...legacy].filter((column) => present.includes(column));
      if (columns.length === 0) return [table, []];
      const order = table === "outstanding_item_events" ? "created_at, id" : "id";
      return [
        table,
        db
          .prepare(`SELECT ${columns.join(", ")} FROM "${table}" ORDER BY ${order}`)
          .all()
          .map((row) => ({ ...row })),
      ];
    }),
  );
  return {
    format: "work-intelligence-export",
    formatVersion: 1,
    schemaVersion: 46,
    exportedAt: "2026-12-05T00:00:00.000Z",
    scope: { type: "all" },
    tables,
  } as unknown as ProjectDataExport;
}
