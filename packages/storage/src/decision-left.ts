import type { DatabaseSync } from "node:sqlite";
import { decode, type ProjectDataRow, type WorkSummaryDecisionInput } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import type { TextSource } from "./replaced-text.js";
import { storedCaseSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";
import { keepUnreadableLeft } from "./unreadable-cells.js";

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

const readLeft = (json: unknown) => decode(CELLS.session_decisions.left_json, typeof json === "string" ? json : null);

/** A stored value; null where nobody spoke for the decision, or nobody can read what was said. */
export function storedLeft(json: unknown): DecisionLeft | null {
  const read = readLeft(json);
  return read.kind === "value" ? (read.value as DecisionLeft) : null;
}

export const isUnreadableLeft = (json: unknown): boolean => readLeft(json).kind === "unreadable";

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

/**
 * What is left of one decision two rows tell of: all that either left. A row nobody spoke for, or nobody can read, left
 * what nobody knows. A text nobody can read stays only where the other row says nothing either.
 */
export function joinedLeft(one: LeftJson, other: LeftJson): LeftJson {
  const both = [storedLeft(one), storedLeft(other)];
  if (both.every((left) => !left)) return isUnreadableLeft(other) && !isUnreadableLeft(one) ? other : one;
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

/** Who made a decision, with what is left of it where that was said: one nobody spoke for reads as it always did. */
export function originAndLeft(origin: unknown, left: unknown): unknown {
  return left ? [origin, left] : origin;
}

/** Every part of what is left is named, so another one can only be one nobody spoke for. */
const NAMES_EVERY_ITEM_SQL = storedCaseSql("left_json", CELLS.session_decisions.left_json, {
  value: `json_type(left_json, '$.items') = 'array' AND COALESCE(json_type(left_json, '$.rule'), 'true') = 'true'
    AND NOT EXISTS (SELECT 1 FROM json_each(left_json, '$.items') part WHERE part.type <> 'text')`,
  absent: "0",
  unreadable: "0",
});

/** Keeps in the history of the Session what `rows`, which a write deletes or gives another value, say that nobody can read. */
export function keepLostLeft(
  db: DatabaseSync,
  sessionId: string,
  rows: readonly { left_json: string | null }[],
  source: TextSource | "import",
  at: string,
): void {
  for (const { left_json: left } of rows)
    if (left !== null && isUnreadableLeft(left)) keepUnreadableLeft(db, sessionId, left, source, at);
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
  { gained, source, at }: { gained: boolean; source: TextSource; at: string },
  decisions: readonly { left?: LeftSaid }[] = [],
): void {
  const said = decisions.flatMap(({ left }, position) => (left ? [{ position, left }] : []));
  if (gained) {
    prepared(
      db,
      `UPDATE session_decisions SET left_json = json_insert(left_json, '$.items[#]', NULL)
       WHERE session_id = ? AND position NOT IN (SELECT value FROM json_each(?))
         AND ${NAMES_EVERY_ITEM_SQL}`,
    ).run(sessionId, JSON.stringify(said.map(({ position }) => position)));
  }
  if (said.length === 0) return;
  const places = said.map(({ position }) => position);
  const before = prepared(
    db,
    `SELECT left_json FROM session_decisions
     WHERE session_id = ? AND retired_at IS NULL AND position IN (SELECT value FROM json_each(?))`,
  ).all(sessionId, JSON.stringify(places)) as Array<{ left_json: string | null }>;
  keepLostLeft(db, sessionId, before, source, at);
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
