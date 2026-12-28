import type { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_CARRIED_TABLES, type ProjectDataExport } from "../../packages/core/src/index.js";
import {
  buildProjectDataExport,
  fileRows,
  type ReadProjectData,
} from "../../packages/storage/src/project-data-export.js";
import { rowsOfProjects } from "../../packages/storage/src/project-data-export-rows.js";

/** The file of a release that did not look whether each row agrees with its parent: an import still reads such files. */
export function uncheckedExport(db: DatabaseSync, projectIds?: string[]): ProjectDataExport {
  const ids =
    projectIds ??
    db
      .prepare("SELECT id FROM projects ORDER BY id")
      .all()
      .map(({ id }) => String(id));
  const rows = Object.fromEntries(
    PROJECT_DATA_CARRIED_TABLES.map((table) => [table, [...fileRows(db, rowsOfProjects(table, ids))]]),
  ) as ReadProjectData["rows"];
  return buildProjectDataExport({ scope: { projectIds: ids }, rows }, (value) => ({
    value,
    redactions: { total: 0, byKind: {} },
  }));
}
