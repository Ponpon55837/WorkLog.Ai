/*
 * How an import settles two copies of a row where one holds a cell nobody can read (#659). Such a cell is no value, so
 * it never replaces one, and it is never what a copy made knowing the other says:
 *
 *   the file is newer, and a cell of it that differs cannot be read  ⟹ the row stays, its counts too, and is listed
 *   both are one version                                             ⟹ each cell from the copy that can be read
 *   a person chose a copy                                            ⟹ the same, and that copy's where both can be
 *   the row is not here                                              ⟹ it is taken as it is
 */

import type { DatabaseSync } from "node:sqlite";
import { projectDataColumnValue } from "@work-intelligence/schema";
import { decode, type ProjectDataRow, type ProjectDataTable } from "@work-intelligence/core";
import { IMPORT_REASON_ZH, type ImportReasonName } from "./import-reason-text.js";
import { unreadableColumns } from "./project-data-json-shapes.js";
import { importedForm } from "./project-data-stored-lists.js";
import { insertServerFacts, type ServerFact } from "./server-facts.js";
import { cellOf } from "./stored-cells.js";
import { keptCopy } from "./stored-value-limits.js";
import { importedOver, unreadableMark } from "./unreadable-cells.js";

/** Two copies of a row, each with the cells the other can read where it cannot. */
export interface SettledCopies {
  /** The row here; the same object where the file fills no cell of it. */
  mine: ProjectDataRow;
  /** The file's row; the same object where it can be read. A cell neither can read stays as it is here. */
  theirs: ProjectDataRow;
  /** The cells of the file nobody can read and that the row here does not hold alike. */
  torn: readonly string[];
}

const cellsOf = (table: ProjectDataTable, row: ProjectDataRow): string[] =>
  unreadableColumns(table, row).flatMap(({ column, derived }) => (derived ? [] : [column]));

/** The kind of a drawing says how its source reads, so they go together. */
const withCell = (column: string): readonly string[] =>
  column === "source" ? ["source", "kind", "format_version"] : [column];

function withCellsOf(
  table: ProjectDataTable,
  row: ProjectDataRow,
  other: ProjectDataRow,
  columns: readonly string[],
): ProjectDataRow {
  // A file from before the column says nothing of it.
  const given = columns.filter((column) => projectDataColumnValue(table, other, column) !== undefined);
  if (given.length === 0) return row;
  return {
    ...row,
    ...Object.fromEntries(
      given.flatMap(withCell).map((column) => [column, projectDataColumnValue(table, other, column) ?? null]),
    ),
  };
}

export function settleCopies(table: ProjectDataTable, here: ProjectDataRow, file: ProjectDataRow): SettledCopies {
  const [ours, theirs] = [cellsOf(table, here), cellsOf(table, file)];
  if (ours.length + theirs.length === 0) return { mine: here, theirs: file, torn: [] };
  const read = importedForm(table, here).row;
  return {
    mine: withCellsOf(
      table,
      here,
      file,
      ours.filter((column) => !theirs.includes(column)),
    ),
    theirs: withCellsOf(table, file, here, theirs),
    torn: theirs.filter((column) => file[column] !== read[column]),
  };
}

/**
 * Of `columns`, which no comparison of the two copies asks for, those that nobody can read here and the file says: what
 * this machine has of its own stays, but a text that says nothing is none of it.
 */
export function filledByFile(
  table: ProjectDataTable,
  here: ProjectDataRow,
  file: ProjectDataRow,
  columns: readonly string[],
): string[] {
  const saidByFile = (column: string) => decode(cellOf(table, column)!, String(file[column] ?? "")).kind === "value";
  return unreadableColumns(table, here)
    .map(({ column }) => column)
    .filter((column) => columns.includes(column) && saidByFile(column));
}

const CELL_REASONS: Readonly<Record<string, ImportReasonName>> = {
  work_summary_json: "cellWorkSummary",
  changed_files_json: "cellChangedFiles",
  changed_files_provenance_json: "cellFileSources",
  changed_file_changes_json: "cellFileStatuses",
  verification_json: "cellVerification",
  left_json: "cellLeft",
  tags_json: "cellTags",
  references_json: "cellReferences",
  applies_to_json: "cellAppliesTo",
  overlaps_json: "cellOverlaps",
  source: "cellDiagram",
  sections_json: "cellSections",
};

/** Why a newer copy is left out, naming each cell of it nobody can read. */
export const tornReason = (columns: readonly string[]): string =>
  IMPORT_REASON_ZH.tornCopy +
  [...new Set(columns)].map((column) => IMPORT_REASON_ZH[CELL_REASONS[column] ?? "cellOther"]).join("");

/** A text here nobody could read that a row the import writes replaces. */
export interface ReplacedCell {
  table: ProjectDataTable;
  column: string;
  text: string;
  /** The row here. */
  row: ProjectDataRow;
}

export function replacedCells(table: ProjectDataTable, here: ProjectDataRow, next: ProjectDataRow): ReplacedCell[] {
  return cellsOf(table, here).flatMap((column) =>
    projectDataColumnValue(table, next, column) === here[column]
      ? []
      : [{ table, column, text: String(here[column]), row: here }],
  );
}

/**
 * Keeps those texts before they are replaced, each where the deletion of its row takes it too: one of a Session or of a
 * row deleted with it in the history of that Session; the others are answered, for the record of the import, each with
 * its project and `owner`, the page of a version and otherwise the row itself.
 */
export function keepReplacedCells(db: DatabaseSync, cells: readonly ReplacedCell[], at: string): object[] {
  const facts: Array<{ sessionId: string; fact: ServerFact }> = [];
  const rest: object[] = [];
  for (const { table, column, text, row } of cells) {
    const sessionId = table === "sessions" ? row.id : row.session_id;
    // A feedback may name no Session.
    const fact = typeof sessionId === "string" ? importedOver(table, column, text) : undefined;
    if (fact) facts.push({ sessionId: String(sessionId), fact });
    else {
      const owner = row.page_id ?? row.id;
      rest.push(keptCopy({ projectId: row.project_id, owner, table, column, previous: unreadableMark(text) }));
    }
  }
  insertServerFacts(db, facts, at);
  return rest;
}

/**
 * A permanent deletion leaves none of them: those of a project, or of one page. A record that nobody can read cannot lose
 * one of them, so it loses its text, and `null` is one nobody can read either.
 */
export function forgetReplacedCells(db: DatabaseSync, of: "projectId" | "owner", id: string): void {
  db.prepare(
    `UPDATE project_data_import_audits
        SET remapped_paths_json = CASE
              WHEN json_valid(remapped_paths_json) AND json_type(remapped_paths_json) = 'object'
              THEN json_set(remapped_paths_json, '$.replacedUnreadable', json((
                SELECT json_group_array(json(value)) FROM json_each(remapped_paths_json, '$.replacedUnreadable')
                 WHERE type = 'object' AND value ->> @of IS NOT @id)))
              ELSE 'null' END
      WHERE instr(remapped_paths_json, @id) > 0
        AND CASE WHEN NOT json_valid(remapped_paths_json) THEN 1
                 WHEN json_type(remapped_paths_json) = 'object'
                 THEN json_type(remapped_paths_json, '$.replacedUnreadable') IS NOT NULL
                 ELSE json_type(remapped_paths_json) <> 'array' END`,
  ).run({ of, id });
}
