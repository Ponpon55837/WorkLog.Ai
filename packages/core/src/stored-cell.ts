import type { StoredJsonShape, StoredNameRule } from "./stored-json-shape.js";

/** What one stored cell says. `unreadable` is not evidence: it is neither "none" nor "0", and its text is kept. */
export type Read<T> =
  | { readonly kind: "absent" }
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "unreadable"; readonly text: string };

/** What a history holds in place of a value nobody could read: its text, masked. Never read as the value itself. */
export interface UnreadableMark {
  readonly unreadable: string;
}

/** The fields of a record stored with a value nobody can read. What the record shows in place of one is not what it says. */
export interface Unreadable<Field extends string> {
  unreadable?: Field[];
}

/** The types `json_type` of SQLite tells apart. */
export type StoredJsonType = "null" | "true" | "false" | "integer" | "real" | "text" | "array" | "object";

/** The one shape of a stored JSON value: what a reader takes, its outermost type, and which of its texts are names. */
export interface Cell<T> {
  readonly types: readonly StoredJsonType[];
  readonly names: StoredJsonShape | null;
  /** The only texts it takes. */
  readonly values?: readonly string[];
  /** Its numbers are whole, and no larger than JavaScript counts exactly. */
  readonly whole?: true;
  /** What `accepts` asks of the parts inside, for SQL to ask the same. */
  readonly inside?: CellParts;
  readonly accepts: (value: unknown) => value is T;
}

/** The one cell of every entry of a list or a record, or the parts of an object by name: those it must have, and those it may. */
export type CellParts = { readonly entry: Cell<unknown> } | { readonly required: Parts; readonly optional: Parts };

export type CellValue<C> = C extends Cell<infer T> ? NonNullable<T> : never;

type Parts = Readonly<Record<string, Cell<unknown>>>;
type PartsOf<P extends Parts> = { [K in keyof P]: P[K] extends Cell<infer T> ? T : never };

function cell<T>(
  types: readonly StoredJsonType[],
  accepts: (value: unknown) => boolean,
  names: StoredJsonShape | null = null,
  inside?: CellParts,
): Cell<T> {
  return { types, names, ...(inside ? { inside } : {}), accepts: accepts as Cell<T>["accepts"] };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Any JSON value; `names` where masking takes its text for a name. */
export const anyCell = (names?: StoredNameRule): Cell<unknown> =>
  cell(["null", "true", "false", "integer", "real", "text", "array", "object"], () => true, names ? { names } : null);

export const textCell = (names?: StoredNameRule): Cell<string> =>
  cell(["text"], (value) => typeof value === "string", names ? { names } : null);

/** A text that is one of `values`, where a reader can do nothing with another one. */
export const enumCell = <T extends string>(values: readonly T[]): Cell<T> => ({
  ...cell(["text"], (value) => (values as readonly unknown[]).includes(value), { names: { oneOf: values } }),
  values,
});

export const integerCell: Cell<number> = { ...cell(["integer", "real"], Number.isSafeInteger), whole: true };

export const trueCell: Cell<true> = cell(["true"], (value) => value === true);

export const listCell = <T>(entry: Cell<T>): Cell<T[]> =>
  cell(
    ["array"],
    (value) => Array.isArray(value) && value.every((item) => entry.accepts(item)),
    entry.names && { item: entry.names },
    { entry },
  );

/** An object with its `required` parts, and its `optional` ones where they are there and not null; others are let be. */
export function objectCell<R extends Parts, O extends Parts = Record<never, never>>(
  required: R,
  optional: O = {} as O,
): Cell<PartsOf<R> & { [K in keyof O]?: PartsOf<O>[K] | null }> {
  const needed = Object.entries(required);
  const allowed = Object.entries(optional);
  const props = Object.fromEntries(
    [...needed, ...allowed].flatMap(([key, part]) => (part.names ? [[key, part.names] as const] : [])),
  );
  return cell(
    ["object"],
    (value) =>
      isObject(value) &&
      needed.every(([key, part]) => Object.hasOwn(value, key) && part.accepts(value[key])) &&
      allowed.every(([key, part]) => (value[key] ?? null) === null || part.accepts(value[key])),
    Object.keys(props).length > 0 ? { props } : null,
    { required, optional },
  );
}

/** An object whose keys are data, not parts. */
export const recordCell = <T>(entry: Cell<T>): Cell<Record<string, T>> =>
  cell(["object"], (value) => isObject(value) && Object.values(value).every((item) => entry.accepts(item)), null, {
    entry,
  });

export const nullableCell = <T>(inner: Cell<T>): Cell<T | null> => ({
  ...inner,
  types: [...inner.types, "null"],
  accepts: (value): value is T | null => value === null || inner.accepts(value),
});

export const eitherCell = <A, B>(one: Cell<A>, other: Cell<B>): Cell<A | B> =>
  cell(
    [...new Set([...one.types, ...other.types])],
    (value) => one.accepts(value) || other.accepts(value),
    one.names || other.names ? { ...one.names, ...other.names } : null,
  );

/** `inner` with a condition its parts do not say, and SQL does not ask. */
export const whereCell = <T>(inner: Cell<T>, holds: (value: T) => boolean): Cell<T> => ({
  ...inner,
  accepts: (value): value is T => inner.accepts(value) && holds(value),
});

/**
 * `D(t)`: absent for SQL NULL, an empty text, and a JSON null the cell accepts; the value where the text parses into the
 * cell; else unreadable. Total: every text has exactly one answer.
 */
export function decode<T>(cell: Cell<T>, text: string | null | undefined): Read<NonNullable<T>> {
  if (text === null || text === undefined || text === "") return { kind: "absent" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "unreadable", text };
  }
  if (!cell.accepts(value)) return { kind: "unreadable", text };
  return value === null || value === undefined ? { kind: "absent" } : { kind: "value", value };
}
