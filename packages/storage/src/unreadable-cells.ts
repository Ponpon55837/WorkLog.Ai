/*
 * A stored value nobody can read is no evidence of what it held, so it is not taken for an empty one (#659):
 *
 *   write of a part over it   ⟹ refused, nothing written
 *   write of the whole of it  ⟹ written, and a history event keeps its text, whoever writes
 *   what the whole of a summary leaves off its lists ⟹ stays: an item pending, a decision retired; the answer counts them
 */

import type { DatabaseSync } from "node:sqlite";
import {
  type CopiedListField,
  type KeptUnlisted,
  type PartlyWrittenField,
  type StoredValueUnreadableResult,
  type Unreadable,
  type UnreadableMark,
} from "@work-intelligence/core";
import type { LanguageText } from "@work-intelligence/shared/language-error";
import { prepared } from "./prepared-statements.js";
import type { TextSource } from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { redactJsonText } from "./secret-redaction.js";
import { insertEvent, serverFact } from "./server-facts.js";
import { columnsOf, unreadableTexts } from "./stored-fields.js";
import { keptCopy } from "./stored-value-limits.js";

type SessionField = Exclude<PartlyWrittenField, "sections"> | "verification";

const FIELD_NAMES = {
  workSummary: { "zh-TW": "工作摘要", "en-US": "work summary" },
  changedFiles: { "zh-TW": "檔案清單", "en-US": "file list" },
  changedFilesProvenance: { "zh-TW": "檔案來源", "en-US": "file sources" },
  changedFileChanges: { "zh-TW": "檔案狀態", "en-US": "file statuses" },
  verification: { "zh-TW": "驗證", "en-US": "verification" },
} as const satisfies Record<SessionField, LanguageText>;

export const SESSION_CELL_FIELDS = Object.keys(FIELD_NAMES) as readonly SessionField[];

const REASONS = {
  workSummary: REASON_ZH.workSummaryUnreadable,
  changedFiles: REASON_ZH.changedFilesUnreadable,
  changedFilesProvenance: REASON_ZH.changedFilesUnreadable,
  changedFileChanges: REASON_ZH.changedFilesUnreadable,
  sections: REASON_ZH.pageSectionsUnreadable,
} as const satisfies Record<PartlyWrittenField, string>;

/** The answer to a write of a part of `field`, whose stored value nobody can read. */
export const storedValueUnreadable = (field: PartlyWrittenField): StoredValueUnreadableResult => ({
  outcome: "stored_value_unreadable",
  field,
  reason: REASONS[field],
});

const COPIED_LISTS = ["tags", "references", "appliesTo"] as const satisfies readonly CopiedListField[];

/**
 * The lists that a new Knowledge record takes from `stored` where `given` names none, as accepting a candidate or
 * replacing an item does. One that nobody can read is refused: the new record would say it was empty.
 */
export function copiedLists(
  stored: Readonly<Record<CopiedListField, string[]>> & Unreadable<string>,
  given: { readonly [Field in CopiedListField]?: string[] },
): Record<CopiedListField, string[]> | StoredValueUnreadableResult<CopiedListField> {
  const field = COPIED_LISTS.find((list) => !given[list] && stored.unreadable?.includes(list));
  if (field) return { outcome: "stored_value_unreadable", field, reason: REASON_ZH.copiedListUnreadable };
  return {
    tags: given.tags ?? stored.tags,
    references: given.references ?? stored.references,
    appliesTo: given.appliesTo ?? stored.appliesTo,
  };
}

export const unreadableMark = (text: string): UnreadableMark => ({ unreadable: redactJsonText(text).value });

/** What a write tells of the rows it left off the lists of a summary, where nobody could read it. */
export const keptUnlisted = (listUnread: boolean, items: number, decisions: number): KeptUnlisted =>
  listUnread && items + decisions > 0 ? { keptUnlisted: { items, decisions } } : {};

/**
 * Inside a write of the whole of `fields`, before it: keeps the text of each one nobody can read as an event, and
 * answers them.
 */
export function keepUnreadable(
  db: DatabaseSync,
  sessionId: string,
  fields: readonly SessionField[],
  source: TextSource,
  at: string,
): ReadonlyMap<SessionField, UnreadableMark> {
  const columns = columnsOf("sessions", SESSION_CELL_FIELDS);
  const row = prepared(db, `SELECT ${columns} FROM sessions WHERE id = ?`).get(sessionId) as
    Record<string, string | null> | undefined;
  const marks = new Map(
    [...(row ? unreadableTexts("sessions", row, fields) : [])].map(
      ([field, text]) => [field, unreadableMark(text)] as const,
    ),
  );
  for (const [field, previous] of marks) {
    keepText(db, sessionId, FIELD_NAMES[field], { field, previous, source }, at);
  }
  return marks;
}

/** The same for what was left of a decision. */
export function keepUnreadableLeft(
  db: DatabaseSync,
  sessionId: string,
  text: string,
  source: TextSource,
  at: string,
): void {
  const name = { "zh-TW": "決策剩下的工作", "en-US": "work left of a decision" };
  keepText(db, sessionId, name, { field: "decisionLeft", previous: unreadableMark(text), source }, at);
}

function keepText(
  db: DatabaseSync,
  sessionId: string,
  name: LanguageText,
  kept: { field: string; previous: UnreadableMark; source: TextSource },
  at: string,
): void {
  const summary =
    `原有的${name["zh-TW"]}讀不懂，已由後來的寫入取代；原文保留在此事件。 ` +
    `The stored ${name["en-US"]} could not be read, and a later write replaced it; this event keeps its text.`;
  insertEvent(db, sessionId, serverFact({ type: "note", summary, details: keptCopy(kept) }), at);
}
