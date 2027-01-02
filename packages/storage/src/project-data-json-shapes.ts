import {
  anyCell,
  decode,
  PROJECT_DATA_EXPORT_COLUMNS,
  type Cell,
  type ProjectDataRow,
  type ProjectDataTable,
} from "@work-intelligence/core";
import { PROJECT_DATA_FIELDS } from "./project-data-fields.js";
import { CELLS, cellOf } from "./stored-cells.js";

interface JsonColumn {
  readonly column: string;
  readonly cell: Cell<unknown>;
  /** Computed from other rows, and SQL NULL until it is. */
  readonly derived: boolean;
}

/** Per table, its JSON columns in a file. */
const JSON_COLUMNS = new Map<string, readonly JsonColumn[]>(
  Object.entries(PROJECT_DATA_EXPORT_COLUMNS).map(([table, columns]: [string, readonly string[]]) => {
    const fields = (PROJECT_DATA_FIELDS as Readonly<Record<string, Readonly<Record<string, unknown>>>>)[table];
    return [
      table,
      columns.flatMap((column) => {
        if (!column.endsWith("_json")) return [];
        const cell = cellOf(table, column);
        if (!cell) throw new Error(`No cell is listed for ${table}.${column}.`);
        return [{ column, cell, derived: fields?.[column] === "derived" && cell.accepts(null) }];
      }),
    ];
  }),
);

/**
 * The columns whose CHECK takes JSON alone.
 *
 * @internal test-only: a test reads them off the schema.
 */
export const CHECKED_JSON: ReadonlySet<string> = new Set([
  "knowledge_feedback.seen_json",
  "session_decisions.left_json",
]);

/**
 * A text that is no JSON, as one such a CHECK takes: the JSON text of it, which holds every character and is no more
 * readable. The spelling of a spelling is itself, so importing the same file again changes nothing.
 */
const checkedText = (place: string, text: string): string =>
  CHECKED_JSON.has(place) && decode(anyCell(), text).kind === "unreadable" ? JSON.stringify(text) : text;

/** The kind of a diagram says whether its source is JSON. */
const DIAGRAM_SOURCE: JsonColumn = { column: "source", cell: CELLS.session_diagrams.source, derived: false };

/** The columns of a file's row that hold JSON. */
const columnsOf = (table: ProjectDataTable, row: ProjectDataRow): readonly JsonColumn[] =>
  table === "session_diagrams" && row.kind === "architecture" ? [DIAGRAM_SOURCE] : JSON_COLUMNS.get(table)!;

/** What `unreadableColumns` asks for of a table's rows; empty for a table without JSON. */
export const jsonColumnNames = (table: ProjectDataTable): string[] =>
  table === "session_diagrams" ? ["kind", "source"] : JSON_COLUMNS.get(table)!.map(({ column }) => column);

/** The JSON columns of a file's row that nobody can read. */
export function unreadableColumns(table: ProjectDataTable, row: ProjectDataRow): JsonColumn[] {
  return columnsOf(table, row).filter(({ column, cell }) => {
    const value = row[column];
    return typeof value === "string" && decode(cell, value).kind === "unreadable";
  });
}

/**
 * The row with each JSON column it can read as `canon(v) = JSON.stringify(JSON.parse(v))`, the one spelling in which
 * SQLite and `JSON.parse` read a repeated key alike. `canon(canon(v)) = canon(v)`, and a value the product wrote is its
 * own. A text nobody can read keeps its bytes (`checkedText` where a CHECK does not take them). The same row when none changes.
 */
export function canonicalJsonColumns(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  let result = row;
  for (const { column, cell } of JSON_COLUMNS.get(table)!) {
    const value = row[column];
    if (typeof value !== "string") continue;
    const read = decode(cell, value);
    if (read.kind === "absent") continue;
    const text = read.kind === "value" ? JSON.stringify(read.value) : checkedText(`${table}.${column}`, value);
    if (text === value) continue;
    if (result === row) result = { ...row };
    result[column] = text;
  }
  return result;
}

/**
 * The row with each JSON `null` that says "nothing stored" as SQL NULL, which SQL readers ask for; the same row when it
 * has none. In a column that says it with `{}` or `[]` a `null` is a text nobody can read, and stays.
 */
export function withoutJsonNulls(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  const empty = JSON_COLUMNS.get(table)!.filter(({ column, cell }) => {
    const value = row[column];
    return typeof value === "string" && value.trim() === "null" && cell.accepts(null);
  });
  return empty.length === 0 ? row : { ...row, ...Object.fromEntries(empty.map(({ column }) => [column, null])) };
}
