/** Readers of stored JSON columns. Nothing here may import zod: the backup worker loads it on its own. */

import type { VerificationSummary, WorkSummarySections } from "@work-intelligence/core";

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

export function parseWorkSummarySections(value: string | null): WorkSummarySections | undefined {
  const parsed = parseJson<Partial<WorkSummarySections>>(value, {});
  if (!parsed || typeof parsed !== "object") {
    return undefined;
  }

  const sections: WorkSummarySections = {
    outcomes: Array.isArray(parsed.outcomes)
      ? parsed.outcomes.filter((item): item is string => typeof item === "string")
      : [],
    scope: Array.isArray(parsed.scope) ? parsed.scope.filter((item): item is string => typeof item === "string") : [],
    decisions: Array.isArray(parsed.decisions)
      ? parsed.decisions.filter((item): item is string => typeof item === "string")
      : [],
    verification: Array.isArray(parsed.verification)
      ? parsed.verification.filter((item): item is string => typeof item === "string")
      : [],
    nextSteps: Array.isArray(parsed.nextSteps)
      ? parsed.nextSteps.filter((item): item is string => typeof item === "string")
      : [],
  };

  const hasStructuredSections = ["outcomes", "scope", "decisions", "verification", "nextSteps"].some((key) =>
    Array.isArray(parsed[key as keyof WorkSummarySections]),
  );
  return hasStructuredSections ? sections : undefined;
}
