import type { DatabaseSync } from "node:sqlite";
import type {
  DecisionQuestions,
  ProjectDataRow,
  WorkSummaryDecisionEntry,
  WorkSummaryDecisionInput,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { pathBasename } from "./search-text.js";
import { parseJson } from "./stored-json.js";

/** What a write says is left of a decision: the places in its `nextSteps` of what is still to do. */
export interface LeftSaid {
  steps: number[];
  rule?: true;
}

/**
 * `left_json`: the IDs of the Session's outstanding items the decision left, whatever became of them since, and
 * whether it governs later work too. A `null` among the items stands for a part nobody spoke for; a decision with no
 * value at all was never spoken for.
 */
interface DecisionLeft {
  items: Array<string | null>;
  rule?: true;
}

/** `left_json` as a row holds it; a row of a file can come without the column. */
type LeftJson = ProjectDataRow[string] | undefined;

/** A stored value, whose shape is checked where a file brings one. */
export const storedLeft = (json: unknown): DecisionLeft | null =>
  parseJson<DecisionLeft | null>(typeof json === "string" ? json : null, null);

/**
 * Whether a list has more open work after a write than before it: some words stand open in it more often. It asks for
 * the words, not for the rows: a row put back or reworded is open work the list did not have, whatever became of it.
 */
export function gainsOpenWork(before: readonly string[], after: readonly string[]): boolean {
  const had = new Map<string, number>();
  for (const text of before) had.set(text, (had.get(text) ?? 0) + 1);
  return after.some((text) => {
    const left = had.get(text) ?? 0;
    had.set(text, left - 1);
    return left <= 0;
  });
}

/** The value with a part nobody spoke for, as `storeDecisionsLeft` adds one. */
export function withUnsaidPart<Value>(json: Value): Value | string {
  const left = storedLeft(json);
  return !left || left.items.includes(null) ? json : JSON.stringify({ ...left, items: [...left.items, null] });
}

/** What is left of one decision two rows tell of: all that either left. A row nobody spoke for left what nobody knows. */
export function joinedLeft(one: LeftJson, other: LeftJson): LeftJson {
  const both = [storedLeft(one), storedLeft(other)];
  if (both.every((left) => !left)) return one;
  return JSON.stringify({
    items: [...new Set(both.flatMap((left) => left?.items ?? [null]))],
    ...(both.some((left) => left?.rule) ? { rule: true } : {}),
  });
}

/** The answer of one sent decision. A rule beside no list of places, or an empty list alone, does not say what is left. */
export function leftSaid({ places, rule }: WorkSummaryDecisionInput): LeftSaid | undefined {
  if (!places || (places.length === 0 && !rule)) return undefined;
  const steps = new Set(places.flatMap(({ nextStep }) => (nextStep === undefined ? [] : [nextStep])));
  return { steps: [...steps], ...(rule ? { rule } : {}) };
}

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

/** Who made a decision, with what is left of it where that was said: one nobody spoke for reads as it always did. */
export function originAndLeft(origin: unknown, left: unknown): unknown {
  return left ? [origin, left] : origin;
}

/**
 * Stores what a write says is left of its decisions, once their rows and the Session's items are written: `decisions`
 * are the live rows by position, and a step is the live item at that place. A decision the write says nothing about
 * keeps its value; where the list has more open work than before (`gainsOpenWork`), that work may belong to it, so a
 * part nobody spoke for joins.
 */
export function storeDecisionsLeft(
  db: DatabaseSync,
  sessionId: string,
  gained: boolean,
  decisions: readonly { left?: LeftSaid }[] = [],
): void {
  const said = decisions.flatMap(({ left }, position) => (left ? [{ position, left }] : []));
  if (gained) {
    prepared(
      db,
      `UPDATE session_decisions SET left_json = json_insert(left_json, '$.items[#]', NULL)
       WHERE session_id = ? AND left_json IS NOT NULL
         AND position NOT IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM json_each(left_json, '$.items') part WHERE part.value IS NULL)`,
    ).run(sessionId, JSON.stringify(said.map(({ position }) => position)));
  }
  if (said.length === 0) return;
  const items = prepared(
    db,
    `SELECT i.position, i.id FROM ${throughIndex("idx_outstanding_items_session", "i")}
     WHERE i.source_session_id = ? AND i.retired_at IS NULL`,
  ).all(sessionId) as Array<{ position: number; id: string }>;
  const itemAt = new Map(items.map(({ position, id }) => [position, id]));
  const store = prepared(
    db,
    `UPDATE session_decisions SET left_json = @left
     WHERE session_id = @sessionId AND position = @position AND retired_at IS NULL AND left_json IS NOT @left`,
  );
  for (const { position, left } of said) {
    const stored: DecisionLeft = {
      items: left.steps.map((step) => itemAt.get(step) ?? null),
      ...(left.rule ? { rule: left.rule } : {}),
    };
    store.run({ sessionId, position, left: JSON.stringify(stored) });
  }
}
