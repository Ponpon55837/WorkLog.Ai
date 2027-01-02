import type { Cell, StoredJsonType } from "@work-intelligence/core";

/** What a CASE over a stored cell gives for each of its three answers. */
interface Answers {
  readonly value: string;
  readonly absent: string;
  readonly unreadable: string;
}

const JSON_TYPES: readonly StoredJsonType[] = ["null", "true", "false", "integer", "real", "text", "array", "object"];
const takesAll = ({ types }: Cell<unknown>) => JSON_TYPES.every((type) => types.includes(type));

/**
 * How much of a cell is asked. `index`: what an index may hold, which takes no subquery, so no more of a list than its
 * first entries, and NULL for a longer one; `rest`: that one's entries alone, where `index` was NULL.
 */
type Part = "whole" | "index" | "rest";

/** A place in the JSON text of `json`, with the expression of its type. */
interface Place {
  readonly json: string;
  readonly path: string;
  readonly type: string;
  /** How many lists it is inside of, which names their rows apart. */
  readonly depth: number;
  readonly part: Part;
}

/** How many entries of a list an index asks for. A longer list is read from its row. */
const INDEXED_ENTRIES = 8;

/** The part `key` of the object at `place`; `missing` is the type it has where it is not there. */
const at = ({ path, ...place }: Place, key: string, missing: "" | "null"): Place => {
  const inner = `${path}.${key}`;
  return { ...place, path: inner, type: `COALESCE(json_type(${place.json}, '${inner}'), '${missing}')` };
};

const quoted = (names: readonly string[]) => names.map((name) => `'${name}'`).join(", ");

/** What a cell asks of a value. */
type Asked = Pick<Cell<unknown>, "types" | "values" | "whole" | "inside">;

/** SQL: `cell` takes what is at `place`, a JSON null before anything else is asked of it. */
function fitsSql(place: Place, cell: Asked): string {
  const inside = insideSql(place, cell);
  // None of the named texts is what JSON of another type is read as.
  if (cell.values && !cell.types.includes("null")) return `IFNULL(${inside}, 0)`;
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
    if (place.part === "index")
      return types.includes("object")
        ? `(json_extract(${place.json}, '${place.path}') IN ('{}', '[]') OR NULL)`
        : firstEntriesSql(place, entry);
    const inner = {
      json: `${row}.value`,
      path: "$",
      type: `${row}.type`,
      depth: place.depth + 1,
      part: "whole" as const,
    };
    const fits = fitsSql(inner, entry);
    // Most lists inside another value are empty, and a subquery costs more than their length.
    const empty =
      place.part === "rest" || place.path === "$" || !types.includes("array")
        ? ""
        : `json_array_length(${place.json}, '${place.path}') = 0 OR `;
    return `${empty}NOT EXISTS (SELECT 1 FROM json_each(${place.json}, '${place.path}') AS ${row} WHERE NOT ${fits})`;
  }
  const isAsked = ([, { inside }]: [string, Asked]) => place.part !== "rest" || inside !== undefined;
  const required = Object.entries(inside.required)
    .filter(isAsked)
    .map(([key, cell]) => fitsSql(at(place, key, ""), cell));
  const optional = Object.entries(inside.optional)
    .filter(([, cell]) => !takesAll(cell))
    .filter(isAsked)
    .map(([key, cell]) => fitsSql(at(place, key, "null"), { ...cell, types: ["null", ...cell.types] }));
  return [...required, ...optional].map((condition) => `(${condition})`).join(" AND ");
}

/**
 * SQL: `entry` takes each entry of the list at `place`; NULL for a long list, and for entries of which more than their
 * type is asked. A place past the end counts as one it takes.
 */
function firstEntriesSql(place: Place, entry: Cell<unknown>): string {
  const length = `json_array_length(${place.json}, '${place.path}')`;
  if (entry.values || entry.whole || entry.inside) return `CASE ${length} WHEN 0 THEN 1 END`;
  const fits = Array.from({ length: INDEXED_ENTRIES }, (_, index) => {
    const path = `${place.path}[${index}]`;
    return fitsSql(
      { ...place, path, type: `IFNULL(json_type(${place.json}, '${path}'), '${entry.types[0]!}')` },
      entry,
    );
  });
  return `CASE WHEN ${length} = 0 THEN 1 WHEN ${length} <= ${INDEXED_ENTRIES} THEN ${fits.join(" AND ")} END`;
}

/**
 * SQL: one of `answers` for the stored text of `column`, as `decode` answers for `cell`. Made from the cell, so the two
 * ask the same; only the condition of a `whereCell` and the inside of an `eitherCell` are not asked here. The outer CASE
 * keeps the JSON functions off a text they would fail on. `value` is in it once, so it may hold a parameter. There is no
 * question with two answers here: "not a value" and "not unreadable" both hold the third, and say nothing of it.
 */
export const storedCaseSql = (column: string, cell: Cell<unknown>, answers: Answers): string =>
  caseSql(column, "whole", cell, answers);

const rootOf = (json: string, part: Part): Place => ({ json, path: "$", type: `json_type(${json})`, depth: 0, part });

/**
 * `storedCaseSql` as far as an index can hold it, which takes no subquery: the same answer, or NULL where a list is too
 * long to tell.
 */
export const indexedCaseSql = (column: string, cell: Cell<unknown>, answers: Answers): string =>
  caseSql(column, "index", cell, answers);

/** `storedCaseSql` for a reader through an index that holds `indexedCaseSql`: the row is read where that is NULL. */
export const throughIndexCaseSql = (column: string, cell: Cell<unknown>, answers: Answers): string =>
  `COALESCE(${indexedCaseSql(column, cell, answers)}, CASE WHEN ${insideSql(rootOf(column, "rest"), cell)} THEN ${answers.value} ELSE ${answers.unreadable} END)`;

/**
 * SQL: no NUL is in `column`. SQLite reads JSON up to one and takes what is before it, where `JSON.parse` refuses the
 * text. `printf` copies a text up to its NUL too, which costs less than a search for it.
 */
const hasNoNulSql = (column: string) => `octet_length(printf('%s', ${column})) = octet_length(${column})`;

function caseSql(column: string, part: Part, cell: Cell<unknown>, { value, absent, unreadable }: Answers): string {
  const inside = insideSql(rootOf(column, part), cell);
  const types = cell.types.filter((type) => type !== "null");
  const fits =
    part === "index"
      ? `CASE ${inside} WHEN 1 THEN ${value} WHEN 0 THEN ${unreadable} END`
      : `CASE WHEN ${inside} THEN ${value} ELSE ${unreadable} END`;
  const whole = inside === "" ? value : fits;
  const ofNull = cell.types.includes("null") ? `WHEN json_type(${column}) = 'null' THEN ${absent} ` : "";
  return `(CASE WHEN json_valid(${column}) AND ${hasNoNulSql(column)} THEN CASE WHEN json_type(${column}) IN (${quoted(types)}) THEN ${whole}
      ${ofNull}ELSE ${unreadable} END
    WHEN COALESCE(${column}, '') = '' THEN ${absent} ELSE ${unreadable} END)`;
}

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
