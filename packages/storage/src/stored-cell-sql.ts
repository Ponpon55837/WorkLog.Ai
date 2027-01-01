import type { Cell, StoredJsonType } from "@work-intelligence/core";

/** What a CASE over a stored cell gives for each of its three answers. */
interface Answers {
  readonly value: string;
  readonly absent: string;
  readonly unreadable: string;
}

const JSON_TYPES: readonly StoredJsonType[] = ["null", "true", "false", "integer", "real", "text", "array", "object"];
const takesAll = ({ types }: Cell<unknown>) => JSON_TYPES.every((type) => types.includes(type));

/** A place in the JSON text of `json`, with the expression of its type. */
interface Place {
  readonly json: string;
  readonly path: string;
  readonly type: string;
  /** How many lists it is inside of, which names their rows apart. */
  readonly depth: number;
}

/** The part `key` of the object at `place`; `missing` is the type it has where it is not there. */
const at = ({ json, path, depth }: Place, key: string, missing: "" | "null"): Place => {
  const inner = `${path}.${key}`;
  return { json, path: inner, type: `COALESCE(json_type(${json}, '${inner}'), '${missing}')`, depth };
};

const quoted = (names: readonly string[]) => names.map((name) => `'${name}'`).join(", ");

/** What a cell asks of a value. */
type Asked = Pick<Cell<unknown>, "types" | "values" | "whole" | "inside">;

/** SQL: `cell` takes what is at `place`, a JSON null before anything else is asked of it. */
function fitsSql(place: Place, cell: Asked): string {
  const inside = insideSql(place, cell);
  if (inside === "") return `${place.type} IN (${quoted(cell.types)})`;
  const nulls = cell.types.includes("null") ? "WHEN 'null' THEN 1 " : "";
  const taken = cell.types.filter((type) => type !== "null").map((type) => `WHEN '${type}' THEN ${inside}`);
  return `CASE ${place.type} ${nulls}${taken.join(" ")} ELSE 0 END`;
}

/** SQL: what `cell` asks of a value of its type at `place` beyond that type; nothing where it asks nothing. */
function insideSql(place: Place, { types, values, whole, inside }: Asked): string {
  // What is in a list is a row of `json_each`, which gives a text or a number as it is, no longer as JSON.
  const ofRow = place.depth > 0 && place.path === "$";
  const atom = ofRow ? place.json : `json_extract(${place.json}, '${place.path}')`;
  if (values) return `${atom} IN (${quoted(values)})`;
  // The range first: a cast of a number beyond it gives the nearest one it can.
  if (whole)
    return `${atom} BETWEEN ${Number.MIN_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER} AND ${atom} = CAST(${atom} AS INTEGER)`;
  if (!inside) return "";
  if ("entry" in inside) {
    const row = `entry${place.depth}`;
    const { entry } = inside;
    if (takesAll(entry)) return "";
    const fits = fitsSql({ json: `${row}.value`, path: "$", type: `${row}.type`, depth: place.depth + 1 }, entry);
    // Most lists inside another value are empty, and a subquery costs more than their length.
    const empty =
      place.path === "$" || !types.includes("array") ? "" : `json_array_length(${place.json}, '${place.path}') = 0 OR `;
    return `${empty}NOT EXISTS (SELECT 1 FROM json_each(${place.json}, '${place.path}') AS ${row} WHERE NOT ${fits})`;
  }
  const required = Object.entries(inside.required).map(([key, cell]) => fitsSql(at(place, key, ""), cell));
  const optional = Object.entries(inside.optional)
    .filter(([, cell]) => !takesAll(cell))
    .map(([key, cell]) => fitsSql(at(place, key, "null"), { ...cell, types: ["null", ...cell.types] }));
  return [...required, ...optional].map((condition) => `(${condition})`).join(" AND ");
}

/**
 * SQL: one of `answers` for the stored text of `column`, as `decode` answers for `cell`. Made from the cell, so the two
 * ask the same; only the condition of a `whereCell` and the inside of an `eitherCell` are not asked here. The outer CASE
 * keeps the JSON functions off a text they would fail on.
 */
export function storedCaseSql(column: string, cell: Cell<unknown>, { value, absent, unreadable }: Answers): string {
  const place = { json: column, path: "$", type: `json_type(${column})`, depth: 0 };
  const inside = insideSql(place, cell);
  const types = cell.types.filter((type) => type !== "null");
  const whole = inside === "" ? value : `CASE WHEN ${inside} THEN ${value} ELSE ${unreadable} END`;
  const ofType = types.map((type) => `WHEN '${type}' THEN ${whole}`).join(" ");
  return `(CASE WHEN json_valid(${column}) THEN CASE json_type(${column}) ${ofType}
      ${cell.types.includes("null") ? `WHEN 'null' THEN ${absent} ` : ""}ELSE ${unreadable} END
    WHEN COALESCE(${column}, '') = '' THEN ${absent} ELSE ${unreadable} END)`;
}

/**
 * Two questions about the stored text of `column`, each answered 0 or 1 and never NULL: is it a value, and is it
 * unreadable. Both 0 is absent.
 */
export const storedCellSql = (column: string, cell: Cell<unknown>): { certain: string; unreadable: string } => ({
  certain: storedCaseSql(column, cell, { value: "1", absent: "0", unreadable: "0" }),
  unreadable: storedCaseSql(column, cell, { value: "0", absent: "0", unreadable: "1" }),
});

/** SQL: the stored list of `column` for a `json_each`, empty unless it is a list of what the cell takes. */
export const storedEntriesSql = (column: string, cell: Cell<unknown>): string =>
  storedCaseSql(column, cell, { value: column, absent: "'[]'", unreadable: "'[]'" });

/** SQL: the stored source list of `column` names one of the IDs bound as a JSON array. */
export const citesSessionsSql = (column: string, cell: Cell<unknown>): string => `EXISTS (
  SELECT 1 FROM json_each(${storedEntriesSql(column, cell)}) AS cited
  WHERE cited.value IN (SELECT value FROM json_each(?))
)`;

/** SQL: how many entries the stored list of `column` holds; NULL where nobody can read it. */
export const storedCountSql = (column: string, cell: Cell<unknown>): string =>
  storedCaseSql(column, cell, { value: `json_array_length(${column})`, absent: "0", unreadable: "NULL" });
