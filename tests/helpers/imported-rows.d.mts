import type { KnowledgeRecord, ProjectDataExport, WorkSessionRecord } from "../../packages/core/src/index.js";

/** What every row of one table gets in place of its JSON columns' values. */
export interface RowEdit {
  table: "sessions" | "knowledge";
  values: Record<string, string>;
}

/** The values at the edge of each column's shape, a column's `turn`th in turn with the others'. */
export function edgeEdits(): RowEdit[];

/** The export of the seeded synthetic world. */
export function seededExport(): ProjectDataExport;

/** The Sessions and Knowledge as the API gives them after an import of `world` with `edit` applied. */
export function rowsAfterImport(
  world: ProjectDataExport,
  edit: RowEdit,
): { sessions: WorkSessionRecord[]; knowledge: KnowledgeRecord[] };
