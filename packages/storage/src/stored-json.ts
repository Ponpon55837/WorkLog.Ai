/** Readers of stored JSON columns. Nothing here may import zod: the backup worker loads it on its own. */

import {
  decode,
  type Cell,
  type CellValue,
  type VerificationSummary,
  type WorkSummarySections,
} from "@work-intelligence/core";
import { CELLS } from "./stored-cells.js";

export const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The value a cell holds: undefined both for an absent one and for one nobody can read, where a reader tells it otherwise. */
export function readable<T>(cell: Cell<T>, text: string | null | undefined): T | undefined {
  const read = decode(cell, text);
  return read.kind === "value" ? read.value : undefined;
}

/**
 * The list of changed files. No CHECK held the entries of a legacy one, so its texts are given even where an entry is
 * none; the list is then unreadable all the same, since what it leaves out is not known.
 */
export function readChangedFiles(json: string | null | undefined): { files: string[]; unreadable: boolean } {
  const read = decode(CELLS.sessions.changed_files_json, json);
  if (read.kind !== "value") return { files: [], unreadable: read.kind === "unreadable" };
  const files = read.value.filter((file): file is string => typeof file === "string");
  return { files, unreadable: files.length < read.value.length };
}

/** A verification without the parts that are JSON null, so a reader meets one form of an undeclared part. */
export function verificationOf({
  summary,
  gaps,
  ...rest
}: CellValue<typeof CELLS.sessions.verification_json>): VerificationSummary {
  return {
    ...(rest as Pick<VerificationSummary, "status">),
    ...(summary === null || summary === undefined ? {} : { summary }),
    ...(gaps === null || gaps === undefined ? {} : { gaps }),
  };
}

/** The five sections of a summary, where at least one is stored. */
export function sectionsOf({
  outcomes,
  scope,
  decisions,
  verification,
  nextSteps,
}: CellValue<typeof CELLS.sessions.work_summary_json>): WorkSummarySections | undefined {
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

/** `sectionsOf` a stored text; the caller says it where nobody can read one. */
export function readSections(text: string | null | undefined): WorkSummarySections | undefined {
  const value = readable(CELLS.sessions.work_summary_json, text);
  return value && sectionsOf(value);
}

/** `verificationOf` a stored text, likewise. */
export function readVerification(text: string | null | undefined): VerificationSummary | undefined {
  const value = readable(CELLS.sessions.verification_json, text);
  return value ? verificationOf(value) : undefined;
}

/** The parts of an event's details: none where they are no object, or where nobody can read them. */
export function eventDetails(text: string | null | undefined): Readonly<Record<string, unknown>> | undefined {
  const details = readable(CELLS.work_events.details_json, text);
  return typeof details === "object" && !Array.isArray(details) ? (details as Record<string, unknown>) : undefined;
}
