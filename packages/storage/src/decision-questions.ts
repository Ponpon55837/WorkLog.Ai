// The questions of a receipt, apart from `decision-left.ts`: that file is in the backup worker, which may not load what
// reads a path (`search-text.ts` brings the schema package).
import type { DatabaseSync } from "node:sqlite";
import type { DecisionQuestions, WorkSummaryDecisionEntry, WorkSummaryDecisionInput } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { storedLeft } from "./decision-left.js";
import { prepared } from "./prepared-statements.js";
import { pathBasename } from "./search-text.js";

/** The decisions of a request, with what tells whether to ask about them. */
interface SentDecisions {
  entries: readonly WorkSummaryDecisionEntry[] | undefined;
  /** Their words as this request stores them, by place: a row in other words is of a later write. */
  words: readonly string[] | undefined;
  /** The files the Session changed. */
  changedFiles: readonly string[];
  /** The places of those that had said what is left before this write. */
  toldBefore?: ReadonlySet<number>;
}

/** Every place an entry names is a file the work changed (its path or its file name, so its file name), and has nothing left. */
function placesAreFiles({ places = [] }: WorkSummaryDecisionInput, fileNames: readonly string[]): boolean {
  return (
    places.length > 0 &&
    places.every(({ place, nextStep }) => nextStep === undefined && fileNames.some((name) => place.includes(name)))
  );
}

/**
 * What a save asks about its decisions, as their rows stand after it, so the same request sent again asks what is still
 * to be asked. A decision is asked about once: the parts nobody spoke for first, whoever sent it.
 */
export function decisionQuestions(db: DatabaseSync, sessionId: string, sent: SentDecisions): DecisionQuestions {
  const entries = (sent.entries ?? []).filter((entry) => (typeof entry === "string" ? entry : entry.text).trim());
  const fileNames = sent.changedFiles.map(pathBasename).filter(Boolean);
  const questionOf = (row: { position: number; text: string; origin: string; left_json: string | null }) => {
    const left = storedLeft(row.left_json);
    const asUser = row.origin === "user_requested";
    if (asUser && (!left || left.items.includes(null))) return "decisionsUnsaid";
    const entry = sent.words?.[row.position] === row.text ? entries[row.position] : undefined;
    if (entry === undefined) return undefined;
    if (typeof entry === "string") return row.origin === "unspecified" ? "originUnsaid" : undefined;
    const nothingLeft = asUser && left?.items.length === 0 && !sent.toldBefore?.has(row.position);
    return nothingLeft && placesAreFiles(entry, fileNames) ? "placesAllChanged" : undefined;
  };
  const rows = prepared(
    db,
    `SELECT d.position, d.text, d.origin, d.left_json
     FROM ${throughIndex("idx_session_decisions_session_position", "d")}
     WHERE d.session_id = ? AND d.retired_at IS NULL ORDER BY d.position`,
  ).all(sessionId) as Array<Parameters<typeof questionOf>[0]>;
  const questions: DecisionQuestions = {};
  for (const row of rows) {
    const question = questionOf(row);
    if (question) (questions[question] ??= []).push(row.position);
  }
  return questions;
}

/** The places of a Session's decisions that some write said what is left of. */
export function toldDecisions(db: DatabaseSync, sessionId: string): Set<number> {
  const rows = prepared(
    db,
    `SELECT d.position FROM ${throughIndex("idx_session_decisions_session_position", "d")}
     WHERE d.session_id = ? AND d.retired_at IS NULL AND d.left_json IS NOT NULL`,
  ).all(sessionId) as Array<{ position: number }>;
  return new Set(rows.map(({ position }) => position));
}
