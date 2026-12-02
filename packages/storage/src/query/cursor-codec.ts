import { createHash } from "node:crypto";

export type CursorValue = string | number;
export type CursorValueKind = "timestamp" | "integer" | "id";

export interface CursorParts {
  readonly name: string;
  readonly version: number;
  readonly databaseHash: string;
  readonly filterHash: string;
  readonly values: readonly CursorValue[];
}

export type CursorDecodeFailure = "malformed" | "other_query" | "other_version";

export type CursorFilterValue = string | number | boolean | null | readonly string[];

const CURSOR_FORMAT = 1;
const MAX_CURSOR_LENGTH = 400;
const MAX_CURSOR_STRING_LENGTH = 200;
const CURSOR_PATTERN = /^[A-Za-z0-9_-]+$/;

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function canonicalValue(value: CursorFilterValue): string | number | boolean | null | string[] {
  return Array.isArray(value) ? [...value].sort() : (value as string | number | boolean | null);
}

export function canonicalJson(filter: Readonly<Record<string, CursorFilterValue>>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(filter).sort()) sorted[key] = canonicalValue(filter[key] as CursorFilterValue);
  return JSON.stringify(sorted);
}

export function hashFilter(
  databaseId: string,
  name: string,
  filter: Readonly<Record<string, CursorFilterValue>>,
): string {
  return sha256Hex(`${databaseId}\n${name}\n${canonicalJson(filter)}`).slice(0, 16);
}

export function hashDatabase(databaseId: string): string {
  return sha256Hex(databaseId).slice(0, 8);
}

export function isValueOfKind(value: unknown, kind: CursorValueKind): value is CursorValue {
  if (typeof value === "string")
    return (kind === "timestamp" || kind === "id") && value.length <= MAX_CURSOR_STRING_LENGTH;
  if (typeof value === "number") {
    return kind === "integer" && Number.isSafeInteger(value);
  }
  return false;
}

export function encodeCursor(parts: CursorParts, kinds: readonly CursorValueKind[]): string {
  if (parts.values.length !== kinds.length) throw new Error("Cursor values do not match the key columns.");
  parts.values.forEach((value, index) => {
    if (!isValueOfKind(value, kinds[index] as CursorValueKind))
      throw new Error("A cursor value is not allowed for its column.");
  });
  const payload = [CURSOR_FORMAT, parts.name, parts.version, parts.databaseHash, parts.filterHash, ...parts.values];
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  // A cursor the decoder would refuse must never be handed out.
  if (encoded.length > MAX_CURSOR_LENGTH) throw new Error("The cursor is longer than the decoder accepts.");
  return encoded;
}

export function decodeCursor(
  cursor: string,
  expected: { readonly name: string; readonly version: number; readonly kinds: readonly CursorValueKind[] },
): CursorParts | CursorDecodeFailure {
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH || !CURSOR_PATTERN.test(cursor)) return "malformed";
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
