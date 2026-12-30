import type { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_CARRIED_TABLES, type ProjectDataExport } from "../../packages/core/src/index.js";
import {
  buildProjectDataExport,
  fileRows,
  type ReadProjectData,
} from "../../packages/storage/src/project-data-export.js";
import { rowsOfProjects, withExportSessions } from "../../packages/storage/src/project-data-export-rows.js";

/** The file of a release that did not look whether each row agrees with its parent: an import still reads such files. */
export function uncheckedExport(db: DatabaseSync, projectIds?: string[]): ProjectDataExport {
  const ids =
    projectIds ??
    db
      .prepare("SELECT id FROM projects ORDER BY id")
      .all()
      .map(({ id }) => String(id));
  db.exec("SAVEPOINT unchecked_export");
  // A database of an earlier release has no first keys: its keys are the ones its records were made under.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'first_idempotency_key'").get())
    db.exec("ALTER TABLE sessions ADD COLUMN first_idempotency_key TEXT");
  // Nor has it the flag of an archive that only a newer item gives.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('knowledge') WHERE name = 'status_overridden'").get())
    db.exec("ALTER TABLE knowledge ADD COLUMN status_overridden INTEGER NOT NULL DEFAULT 0");
  const rows = withExportSessions(db, ids, () =>
    Object.fromEntries(
      PROJECT_DATA_CARRIED_TABLES.map((table) => [table, [...fileRows(db, rowsOfProjects(table, ids))]]),
    ),
  ) as ReadProjectData["rows"];
  db.exec("ROLLBACK TO unchecked_export; RELEASE unchecked_export");
  return buildProjectDataExport({ scope: { projectIds: ids }, rows }, (value) => ({
    value,
    redactions: { total: 0, byKind: {} },
  }));
}
