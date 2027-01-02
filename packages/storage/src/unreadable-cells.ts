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
  type RequestListField,
  type StoredValueUnreadableResult,
  type Unreadable,
  type UnreadableMark,
} from "@work-intelligence/core";
import type { LanguageText } from "@work-intelligence/shared/language-error";
import { prepared } from "./prepared-statements.js";
import type { TextSource } from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { redactJsonText } from "./secret-redaction.js";
import { insertEvent, serverFact, type ServerFact } from "./server-facts.js";
import { columnsOf, unreadableTexts } from "./stored-fields.js";
import { keptCopy } from "./stored-value-limits.js";

type SessionField = Exclude<PartlyWrittenField, "sections"> | "verification";

interface KeptText {
  field: string;
  previous: UnreadableMark;
  source: TextSource | "import";
}

const FIELD_NAMES = {
  workSummary: { "zh-TW": "工作摘要", "en-US": "work summary" },
  changedFiles: { "zh-TW": "檔案清單", "en-US": "file list" },
  changedFilesProvenance: { "zh-TW": "檔案來源", "en-US": "file sources" },
  changedFileChanges: { "zh-TW": "檔案狀態", "en-US": "file statuses" },
  verification: { "zh-TW": "驗證", "en-US": "verification" },
} as const satisfies Record<SessionField, LanguageText>;

const LEFT_NAME: LanguageText = { "zh-TW": "決策剩下的工作", "en-US": "work left of a decision" };

const SUMMARY_UPDATE = {
  field: "workSummaryUpdate",
  name: { "zh-TW": "工作摘要修改紀錄", "en-US": "change of the work summary" },
};
const VERIFICATION_UPDATE = {
  field: "verificationUpdate",
  name: { "zh-TW": "驗證修改紀錄", "en-US": "change of the verification" },
};

/**
 * What the history calls the cells an import can replace of a Session and of the rows deleted with it: a text kept there
 * goes with its row.
 */
const REPLACED_CELLS: Readonly<Record<string, { field: string; name: LanguageText }>> = {
  ...Object.fromEntries(
    (Object.keys(FIELD_NAMES) as SessionField[]).map((field) => [
      `sessions.${columnsOf("sessions", [field])}`,
      { field, name: FIELD_NAMES[field] },
    ]),
  ),
  "session_decisions.left_json": { field: "decisionLeft", name: LEFT_NAME },
  "session_diagrams.source": { field: "diagramSource", name: { "zh-TW": "圖表", "en-US": "diagram" } },
  "work_events.details_json": { field: "eventDetails", name: { "zh-TW": "事件細節", "en-US": "event details" } },
  "session_verification_updates.previous_json": VERIFICATION_UPDATE,
  "session_verification_updates.resulting_json": VERIFICATION_UPDATE,
  "session_work_summary_updates.work_summary_json": SUMMARY_UPDATE,
  "session_work_summary_updates.previous_work_summary_json": SUMMARY_UPDATE,
  "session_work_summary_updates.resulting_work_summary_json": SUMMARY_UPDATE,
  "knowledge_feedback.seen_json": {
    field: "knowledgeFeedback",
    name: { "zh-TW": "知識回饋", "en-US": "Knowledge feedback" },
  },
};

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

/** The answer to what is written for a request whose sources nobody can read: what it cites cannot be checked. */
export const requestSourcesUnreadable = (): StoredValueUnreadableResult<RequestListField> => ({
  outcome: "stored_value_unreadable",
  field: "sourceSessionIds",
  reason: REASON_ZH.requestSourcesUnreadable,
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

const REPLACED_TEXT = {
  "zh-TW": (name: string, kept: string) => `原有的${name}讀不出來，已由後來的寫入取代；${kept}。`,
  "en-US": (name: string, kept: string) =>
    `The stored ${name} could not be read, and a later write replaced it; ${kept}.`,
};
const KEPT_WHOLE: LanguageText = { "zh-TW": "原文保留在此事件", "en-US": "this event keeps its text" };
const keptStart = (length: number): LanguageText => ({
  "zh-TW": `原文共 ${length} 個字元，超過可保存的長度，此事件只保留開頭`,
  "en-US": `its text of ${length} characters was too long to keep, so this event has only the start of it`,
});

/** `length` is of the text as it was stored, before masking. */
function keptText(name: LanguageText, kept: KeptText, length: number): ServerFact {
  const details = keptCopy(kept);
  const said = details === kept ? KEPT_WHOLE : keptStart(length);
  return serverFact({
    type: "note",
    summary: `${REPLACED_TEXT["zh-TW"](name["zh-TW"], said["zh-TW"])} ${REPLACED_TEXT["en-US"](name["en-US"], said["en-US"])}`,
    details: { ...details },
  });
}

/** The event that keeps the text of a cell an import replaces; undefined for one of a row that outlives its Session. */
export function importedOver(table: string, column: string, text: string): ServerFact | undefined {
  const cell = REPLACED_CELLS[`${table}.${column}`];
  return (
    cell && keptText(cell.name, { field: cell.field, previous: unreadableMark(text), source: "import" }, text.length)
  );
}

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
  const marks = new Map<SessionField, UnreadableMark>();
  for (const [field, text] of row ? unreadableTexts("sessions", row, fields) : []) {
    const previous = unreadableMark(text);
    marks.set(field, previous);
    insertEvent(db, sessionId, keptText(FIELD_NAMES[field], { field, previous, source }, text.length), at);
  }
  return marks;
}

/** The same for what was left of a decision. */
export function keepUnreadableLeft(
  db: DatabaseSync,
  sessionId: string,
  text: string,
  source: KeptText["source"],
  at: string,
): void {
  const kept: KeptText = { field: "decisionLeft", previous: unreadableMark(text), source };
  insertEvent(db, sessionId, keptText(LEFT_NAME, kept, text.length), at);
}
