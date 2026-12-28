import { DatabaseSync } from "node:sqlite";
import type { ProjectDataExportScope } from "../../packages/core/src/index.js";

/** The scope an export of all projects is asked with: every id there is now. */
export function everyProject(store: { listProjects(): Array<{ id: string }> }): ProjectDataExportScope {
  return { projectIds: store.listProjects().map(({ id }) => id) };
}

/** The same for a caller that holds only the file, as the background worker does. */
export function everyProjectIn(databasePath: string): ProjectDataExportScope {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const projects = db.prepare("SELECT id FROM projects").all();
    return { projectIds: projects.map(({ id }) => String(id)) };
  } finally {
    db.close();
  }
}
