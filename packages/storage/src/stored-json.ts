/** Readers of stored JSON columns. Nothing here may import zod: the backup worker loads it on its own. */

import {
  decode,
  type CellValue,
  type Read,
  type VerificationSummary,
  type WorkSummarySections,
} from "@work-intelligence/core";
import { CELLS } from "./stored-cells.js";

export const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** Why a reader takes a value nobody can read for none and says nothing of it itself: what keeps that from being lost. */
export const WITHOUT_WORD = {
  beside: "the record it is read for names the column in `unreadable`, or the same answer counts it",
  history: "the write that replaces the text keeps it in the history",
  again: "nothing is concluded: what hangs on it is asked for, listed or refused as if nothing was known of it",
  running: "a Session is in progress only where its verification says so; one nobody can read hides no Session",
  search: "the index takes words; a record found by its other texts names the column, one not found is a known limit",
  masking: "masking looks for copies of readable texts; it masks one nobody can read as a whole",
} as const;

/** The value of a read whose unreadable text needs no word here; `silent-reads.test.ts` lists every use with its reason. */
export function withoutWord<T>(read: Read<T>, _why: keyof typeof WITHOUT_WORD): T | undefined {
  return read.kind === "value" ? read.value : undefined;
}

/** `read` with what `map` makes of its value; nothing is stored where that is nothing. */
export function mapRead<T, U>(read: Read<T>, map: (value: T) => U | undefined): Read<U> {
  if (read.kind !== "value") return read;
  const value = map(read.value);
  return value === undefined ? { kind: "absent" } : { kind: "value", value };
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

export const readSections = (text: string | null | undefined): Read<WorkSummarySections> =>
  mapRead(decode(CELLS.sessions.work_summary_json, text), sectionsOf);

export const readVerification = (text: string | null | undefined): Read<VerificationSummary> =>
  mapRead(decode(CELLS.sessions.verification_json, text), verificationOf);

/** The parts of an event's details: none where they are no object. */
export const readEventDetails = (text: string | null | undefined): Read<Readonly<Record<string, unknown>>> =>
  mapRead(decode(CELLS.work_events.details_json, text), (details) =>
    typeof details === "object" && !Array.isArray(details) ? (details as Record<string, unknown>) : undefined,
  );
