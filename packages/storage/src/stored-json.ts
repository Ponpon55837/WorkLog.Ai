/** Readers of stored JSON columns. Nothing here may import zod: the backup worker loads it on its own. */

import { decode, type Cell, type VerificationSummary, type WorkSummarySections } from "@work-intelligence/core";
import { CELLS } from "./stored-cells.js";

/** `fallback` for a value that is absent: SQL NULL, JSON `null`, or text that is not JSON. */
export function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) {
    return fallback;
  }

  try {
    return (JSON.parse(value) as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

/** `fallback` for a value that is absent or that nobody can read. */
export function storedValue<T>(
  cell: Cell<T>,
  text: string | null | undefined,
  fallback: NonNullable<T>,
): NonNullable<T> {
  const read = decode(cell, text);
  return read.kind === "value" ? read.value : fallback;
}

export const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The column has no CHECK constraint, so a legacy row may hold malformed JSON or non-string entries. */
export function parseChangedFiles(json: string | null | undefined): string[] {
  const parsed = parseJson<unknown>(json ?? null, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.every((file) => typeof file === "string")
    ? (parsed as string[])
    : parsed.filter((file): file is string => typeof file === "string");
}

/** The value of a column whose readers show it only when it is there: undefined unless it decodes to an object. */
export function parseStoredObject<T extends object>(json: string | null | undefined): T | undefined {
  const value = parseJson<unknown>(json ?? null, undefined);
  return typeof value === "object" && !Array.isArray(value) ? (value as T) : undefined;
}

/** A stored verification without the parts that are JSON null, so a reader meets one form of an undeclared part. */
export function parseVerification(json: string | null): VerificationSummary | undefined {
  const stored = parseStoredObject<VerificationSummary>(json);
  return stored && (Object.fromEntries(Object.entries(stored).filter(([, part]) => part !== null)) as typeof stored);
}

/**
 * The five sections, where at least one is stored. A summary nobody can read has none, and `unreadableIn` tells it from
 * one that is not there.
 */
export function parseWorkSummarySections(value: string | null): WorkSummarySections | undefined {
  const read = decode(CELLS.sessions.work_summary_json, value);
  if (read.kind !== "value") return undefined;
  const { outcomes, scope, decisions, verification, nextSteps } = read.value;
  const stored = [outcomes, scope, decisions, verification, nextSteps];
  if (stored.every((section) => !section)) return undefined;
  return {
    outcomes: outcomes ?? [],
    scope: scope ?? [],
    decisions: decisions ?? [],
    verification: verification ?? [],
    nextSteps: nextSteps ?? [],
  };
}
