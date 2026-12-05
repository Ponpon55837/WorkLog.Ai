import { createHash } from "node:crypto";
import {
  CURSOR_DATABASE_HASH_LENGTH,
  CURSOR_FILTER_HASH_LENGTH,
  CURSOR_FORMAT,
  CURSOR_MAX_LENGTH,
  cursorPayload,
  parseInstant,
  type CursorValueKind,
  type KeysetCursorShape,
} from "@work-intelligence/core";

export type CursorValue = string | number;
export type { CursorValueKind };

export interface CursorParts {
  readonly name: string;
  readonly version: number;
  readonly databaseHash: string;
  readonly filterHash: string;
  readonly values: readonly CursorValue[];
}

export type CursorDecodeFailure = "malformed" | "other_query" | "other_version";

export type CursorFilterValue = string | number | boolean | null | readonly string[];

const CURSOR_PATTERN = /^[A-Za-z0-9_-]+$/;

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function canonicalValue(value: CursorFilterValue): string | number | boolean | null | string[] {
  return Array.isArray(value) ? [...value].sort() : (value as string | number | boolean | null);
}

function canonicalJson(filter: Readonly<Record<string, CursorFilterValue>>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(filter).sort()) sorted[key] = canonicalValue(filter[key] as CursorFilterValue);
  return JSON.stringify(sorted);
}

/**
 * The hash a cursor carries of the query it belongs to: its filter and, when it has one, the range of its first key
 * column (in order, ends kept apart, so `[a, b)` and `[b, a)` differ). A range with no end hashes as no range. The
 * canonical JSON has no raw line break, so the range's line cannot be mistaken for part of the filter.
 */
export function hashFilter(
  databaseId: string,
  name: string,
  filter: Readonly<Record<string, CursorFilterValue>>,
  range?: { readonly from?: CursorValue; readonly before?: CursorValue },
): string {
  const bounded = range !== undefined && (range.from !== undefined || range.before !== undefined);
  const rangeLine = bounded ? `\n${JSON.stringify([range.from ?? null, range.before ?? null])}` : "";
  return sha256Hex(`${databaseId}\n${name}\n${canonicalJson(filter)}${rangeLine}`).slice(0, CURSOR_FILTER_HASH_LENGTH);
}

export function hashDatabase(databaseId: string): string {
  return sha256Hex(databaseId).slice(0, CURSOR_DATABASE_HASH_LENGTH);
}

/**
 * Both kinds are fixed-width: a safe integer, or a canonical instant, which `parseInstant` gives back unchanged (ASCII,
 * so code-unit order is byte order).
 */
function isValueOfKind(value: unknown, kind: CursorValueKind): value is CursorValue {
  if (kind === "integer") return typeof value === "number" && Number.isSafeInteger(value);
  return typeof value === "string" && parseInstant(value) === value;
}

/**
 * Throws unless `value` is of `kind`: the check on every value a keyset bound compares in Node.js (a range end, a cursor
 * value, a source's constant key). Within one kind the values share one storage class and are ASCII text or safe
 * integers, and there JavaScript's `<` is SQLite's BINARY order. Outside it the two orders differ: SQLite puts every
 * number before every text, and compares text by UTF-8 bytes where JavaScript compares UTF-16 code units (U+FFFF sorts
 * before U+1F600 in SQLite and after it in JavaScript). A bound compared in the wrong order selects other rows without
 * an error, so it is refused instead. The message does not echo the value.
 */
export function assertKeyValue(value: unknown, kind: CursorValueKind): asserts value is CursorValue {
  if (!isValueOfKind(value, kind)) throw new Error(`A key bound is not of kind ${kind}.`);
}

/**
 * The cursor after a row. Its length is at most `cursorLength` of its list by construction (fixed-width values, fixed-length
 * hashes), so there is no length check to fail: a value outside its kind is a broken reader and throws.
 */
export function encodeCursor(parts: CursorParts, kinds: readonly CursorValueKind[]): string {
  if (parts.values.length !== kinds.length) throw new Error("Cursor values do not match the key columns.");
  parts.values.forEach((value, index) => {
    if (!isValueOfKind(value, kinds[index] as CursorValueKind))
      throw new Error("A cursor value is not allowed for its column.");
  });
  return Buffer.from(cursorPayload(parts, parts.databaseHash, parts.filterHash, parts.values), "utf8").toString(
    "base64url",
  );
}

/**
 * The parts of a cursor of `expected`, or why it is not one. Text longer than any list's cursor is refused before it is
 * parsed; a cursor whose values pass their kinds is within its own list's bound, so no second length check is needed.
 */
export function decodeCursor(cursor: string, expected: KeysetCursorShape): CursorParts | CursorDecodeFailure {
  if (cursor.length === 0 || cursor.length > CURSOR_MAX_LENGTH || !CURSOR_PATTERN.test(cursor)) return "malformed";
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return "malformed";
  }
  if (!Array.isArray(payload) || payload.length < 5 || payload[0] !== CURSOR_FORMAT) return "malformed";
  const [, name, version, databaseHash, filterHash, ...values] = payload as unknown[];
  if (
    typeof name !== "string" ||
    typeof version !== "number" ||
    typeof databaseHash !== "string" ||
    typeof filterHash !== "string"
  ) {
    return "malformed";
  }
  if (name !== expected.name) return "other_query";
  if (version !== expected.version) return "other_version";
  if (values.length !== expected.kinds.length) return "malformed";
  if (!values.every((value, index) => isValueOfKind(value, expected.kinds[index] as CursorValueKind)))
    return "malformed";
  return { name, version, databaseHash, filterHash, values: values as CursorValue[] };
}
