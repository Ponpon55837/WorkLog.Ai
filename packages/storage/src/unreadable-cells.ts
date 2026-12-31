/*
 * A stored value nobody can read is no evidence of what it held, so it is not taken for an empty one (#659):
 *
 *   write of a part over it   ⟹ refused, nothing written
 *   write of the whole of it  ⟹ written, and a history event keeps its text, whoever writes
 */

import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  type PartlyWrittenField,
  type StoredValueUnreadableResult,
  type UnreadableMark,
} from "@work-intelligence/core";
import type { LanguageText } from "@work-intelligence/shared/language-error";
import { prepared } from "./prepared-statements.js";
import type { TextSource } from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { redactJsonText } from "./secret-redaction.js";
import { insertEvent, serverFact } from "./server-facts.js";
import { CELLS } from "./stored-cells.js";
import { keptCopy } from "./stored-value-limits.js";

type SessionField = Exclude<PartlyWrittenField, "sections"> | "verification";

const SESSION_CELLS = {
  workSummary: ["work_summary_json", { "zh-TW": "工作摘要", "en-US": "work summary" }],
  changedFiles: ["changed_files_json", { "zh-TW": "檔案清單", "en-US": "file list" }],
  changedFilesProvenance: ["changed_files_provenance_json", { "zh-TW": "檔案來源", "en-US": "file sources" }],
  changedFileChanges: ["changed_file_changes_json", { "zh-TW": "檔案狀態", "en-US": "file statuses" }],
  verification: ["verification_json", { "zh-TW": "驗證", "en-US": "verification" }],
} as const satisfies Record<SessionField, readonly [keyof typeof CELLS.sessions, LanguageText]>;

export const SESSION_CELL_FIELDS = Object.keys(SESSION_CELLS) as readonly SessionField[];

type SessionCells = Readonly<Record<(typeof SESSION_CELLS)[SessionField][0], string | null>>;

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

export const unreadableMark = (text: string): UnreadableMark => ({ unreadable: redactJsonText(text).value });

/** Which of `fields` of a stored Session nobody can read, each with its text. */
export function unreadableIn<Field extends SessionField>(
  row: SessionCells,
  fields: readonly Field[],
): ReadonlyMap<Field, string> {
  return new Map(
    fields.flatMap((field) => {
      const [column] = SESSION_CELLS[field];
      const read = decode<unknown>(CELLS.sessions[column], row[column]);
      return read.kind === "unreadable" ? [[field, read.text] as const] : [];
    }),
  );
}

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
  const columns = Object.values(SESSION_CELLS).map(([column]) => column);
  const row = prepared(db, `SELECT ${columns.join(", ")} FROM sessions WHERE id = ?`).get(sessionId) as
    SessionCells | undefined;
  const marks = new Map(
    [...(row ? unreadableIn(row, fields) : [])].map(([field, text]) => [field, unreadableMark(text)] as const),
  );
  for (const [field, previous] of marks) {
    const [, name] = SESSION_CELLS[field];
    const summary =
      `原有的${name["zh-TW"]}讀不懂，已由後來的寫入取代；原文保留在此事件。 ` +
      `The stored ${name["en-US"]} could not be read, and a later write replaced it; this event keeps its text.`;
    insertEvent(
      db,
      sessionId,
      serverFact({ type: "note", summary, details: keptCopy({ field, previous, source }) }),
      at,
    );
  }
  return marks;
}
