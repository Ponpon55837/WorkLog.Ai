import type { Cell, CellParts, StoredJsonType } from "@work-intelligence/core";

/** What a CASE over a stored cell gives for each of its three answers. */
interface Answers {
  readonly value: string;
  readonly absent: string;
  readonly unreadable: string;
}

const JSON_TYPES: readonly StoredJsonType[] = ["null", "true", "false", "integer", "real", "text", "array", "object"];

/** A place in the JSON text of `json`, with the expression of its type. */
interface Place {
  readonly json: string;
  readonly path: string;
  readonly type: string;
  /** How many lists it is inside of, which names their rows apart. */
  readonly depth: number;
}

const at = ({ json, path, depth }: Place, key: string): Place => {
  const inner = `${path}.${key}`;
  return { json, path: inner, type: `json_type(${json}, '${inner}')`, depth };
};

/** SQL: `cell` takes what is at `place`; a part that is not there is taken as a JSON null is. */
function fitsSql(place: Place, { types, values, inside }: Pick<Cell<unknown>, "types" | "values" | "inside">): string {
  const quoted = (names: readonly string[]) => names.map((name) => `'${name}'`).join(", ");
  if (values) return `COALESCE(json_extract(${place.json}, '${place.path}'), '') IN (${quoted(values)})`;
  const inner = inside ? insideSql(place, inside) : "";
  if (inner === "") return `COALESCE(${place.type}, 'null') IN (${quoted(types)})`;
  const taken = types.find((type) => type !== "null")!;
  return `CASE COALESCE(${place.type}, 'null') WHEN 'null' THEN ${types.includes("null") ? 1 : 0} WHEN '${taken}' THEN ${inner} ELSE 0 END`;
}

/** SQL: what is inside the list or the object at `place` is what the cell asks for; nothing where it asks nothing. */
function insideSql(place: Place, parts: CellParts): string {
  if ("entry" in parts) {
    const row = `entry${place.depth}`;
    const { entry } = parts;
    if (entry.types.length === JSON_TYPES.length) return "";
    const fits = fitsSql({ json: `${row}.value`, path: "$", type: `${row}.type`, depth: place.depth + 1 }, entry);
    // Most lists inside another value are empty, and a subquery costs more than their length.
    const empty = place.path === "$" ? "" : `json_array_length(${place.json}, '${place.path}') = 0 OR `;
    return `${empty}NOT EXISTS (SELECT 1 FROM json_each(${place.json}, '${place.path}') AS ${row} WHERE NOT ${fits})`;
  }
  const required = Object.entries(parts.required).map(([key, cell]) =>
    cell.types.length === JSON_TYPES.length ? `${at(place, key).type} IS NOT NULL` : fitsSql(at(place, key), cell),
  );
  const optional = Object.entries(parts.optional).flatMap(([key, cell]) =>
    cell.types.length === JSON_TYPES.length
      ? []
      : [fitsSql(at(place, key), { ...cell, types: ["null", ...cell.types] })],
  );
  return [...required, ...optional].map((condition) => `(${condition})`).join(" AND ");
}

/**
 * SQL: one of `answers` for the stored text of `column`, as `decode` answers for `cell`. Made from the cell, so the two
 * ask the same; only the condition of a `whereCell`, the whole numbers of an `integerCell` and the inside of an
 * `eitherCell` are not asked here. The outer CASE keeps the JSON functions off a text they would fail on.
 */
export function storedCaseSql(column: string, cell: Cell<unknown>, { value, absent, unreadable }: Answers): string {
  const place = { json: column, path: "$", type: `json_type(${column})`, depth: 0 };
  const inside = cell.inside ? insideSql(place, cell.inside) : "";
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
