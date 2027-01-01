import type { Cell, StoredJsonType } from "@work-intelligence/core";

/** The names `json_type` and the `type` of `json_each` give. */
const SQL_TYPES: Readonly<Record<StoredJsonType, readonly string[]>> = {
  null: ["null"],
  boolean: ["true", "false"],
  integer: ["integer"],
  real: ["real"],
  text: ["text"],
  array: ["array"],
  object: ["object"],
};

const typeList = (types: readonly StoredJsonType[]): string =>
  types
    .flatMap((type) => SQL_TYPES[type])
    .map((name) => `'${name}'`)
    .join(", ");

/**
 * Two questions about the stored text of `column`, each answered 0 or 1 and never NULL: is it certainly a value, and is
 * it unreadable. Both 0 is absent. They see the outermost type, and with `entries` the type of each entry of a list;
 * `decode` sees the rest. The outer CASE keeps the JSON functions off a text they would fail on.
 */
export function storedCellSql(
  column: string,
  cell: Cell<unknown>,
  { entries = false }: { entries?: boolean } = {},
): { certain: string; unreadable: string } {
  const valueTypes = cell.types.filter((type) => type !== "null");
  const ofEntries =
    entries && cell.entries
      ? ` AND NOT EXISTS (SELECT 1 FROM json_each(${column}) AS entry WHERE entry.type NOT IN (${typeList(cell.entries)}))`
      : "";
  const answer = (value: 0 | 1, other: 0 | 1) => `(CASE WHEN COALESCE(${column}, '') = '' THEN 0
    WHEN json_valid(${column}) THEN CASE
      WHEN json_type(${column}) = 'null' THEN ${cell.types.includes("null") ? 0 : other}
      WHEN json_type(${column}) IN (${typeList(valueTypes)})${ofEntries} THEN ${value} ELSE ${other} END
    ELSE ${other} END)`;
  return { certain: answer(1, 0), unreadable: answer(0, 1) };
}

/** SQL: the stored list of `column` for a `json_each`, empty unless it is certainly a list of what the cell takes. */
export const storedEntriesSql = (column: string, cell: Cell<unknown>): string =>
  `CASE WHEN ${storedCellSql(column, cell, { entries: true }).certain} THEN ${column} ELSE '[]' END`;

/** SQL: the stored source list of `column` names one of the IDs bound as a JSON array. */
export const citesSessionsSql = (column: string, cell: Cell<unknown>): string => `EXISTS (
  SELECT 1 FROM json_each(${storedEntriesSql(column, cell)}) AS cited
  WHERE cited.value IN (SELECT value FROM json_each(?))
)`;

/** SQL: how many entries the stored list of `column` holds; NULL where nobody can read it. */
export function storedCountSql(column: string, cell: Cell<unknown>): string {
  const { certain, unreadable } = storedCellSql(column, cell, { entries: true });
  return `CASE WHEN ${certain} THEN json_array_length(${column}) WHEN ${unreadable} THEN NULL ELSE 0 END`;
}
