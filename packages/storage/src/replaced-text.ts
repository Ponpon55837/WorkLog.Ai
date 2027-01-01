import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type {
  SessionSideEffects,
  UnreadableMark,
  VerificationSummary,
  WorkSummarySections,
} from "@work-intelligence/core";
import { inEachLanguage, type LanguageText } from "@work-intelligence/shared/language-error";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { redactStoredValue } from "./secret-redaction.js";
import { DETAIL_FIELD_SQL, detailsCaseSql, HISTORY_EVENT_SQL, insertEvent, serverFact } from "./server-facts.js";
import { sameVerification } from "./session-record-codecs.js";
import { readUpdateLogEntry, updateLogEntryOf } from "./session-text-writes.js";
import { isTexts, readSections, readVerification, withoutWord } from "./stored-json.js";
import { storedShape } from "./stored-json-shapes.js";
import { keptCopy } from "./stored-value-limits.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql } from "./stored-cell-sql.js";

/*
 * What a person wrote in a Session outlives the write of an Agent that replaces it (#747). A field is its items: those
 * of a list, and a text is one.
 *
 *   d(x)      = the first 8 hex digits of the SHA-256 of x as JSON
 *   mark'(f)  = { d(x) : x ∈ new(f) ∧ ( x ∈ old(f) ? d(x) ∈ mark(f) : the writer is an Agent ) }
 *   told(f)   ⟺ the writer is an Agent ∧ ∃ x ∈ old(f) ∖ new(f) : d(x) ∉ mark(f)
 *   told(f)   ⟹ a history event { field: f, previous: old(f) }
 *
 * mark(f) is what an Agent put there and nobody after it, so every writer moves it: an Agent, a person, an import. It is
 * only of this computer: no file has it. A text added to a text is that text going on, and the Agent's where all of it is.
 *
 * The same call sent again finds the text it wrote, and is told the same by the records of the last write
 * (`toldAgain`). An Agent's write of f that has nothing to tell leaves quiet(f), since two writes can share an instant
 * and some fields keep a history of every change; quiet(f) proves nothing of a text, and the next write of f moves it.
 */

/** Whether a decision the write leaves out stays as a row: it may be a person's, or nobody could read the list it was on. */
export const keepsLeftOut = ({ replaced = [] }: SessionSideEffects, listUnread: boolean): boolean =>
  listUnread || replaced.some(({ field }) => field === "workSummary.decisions");

export type TextSource = "agent" | "web";
/** mark(f) by field, its digests one after another; and an empty entry for each quiet(f). */
export type TextMarks = Readonly<Record<string, string>>;

const VERIFICATION = "verification";
const WORK_SUMMARY_FIELDS = {
  outcomes: { "zh-TW": "成果", "en-US": "outcomes" },
  scope: { "zh-TW": "範圍", "en-US": "scope" },
  decisions: { "zh-TW": "決策", "en-US": "decisions" },
  verification: { "zh-TW": "驗證說明", "en-US": "verification notes" },
  nextSteps: { "zh-TW": "下一步", "en-US": "next steps" },
} as const satisfies Record<keyof WorkSummarySections, LanguageText>;

/** The name of each text field with a history in the events, as its note says it. */
export const NOTED_TEXT_FIELDS: ReadonlyMap<string, LanguageText> = new Map<string, LanguageText>([
  ["title", { "zh-TW": "標題", "en-US": "title" }],
  ["summary", { "zh-TW": "摘要", "en-US": "summary" }],
  ...Object.entries(WORK_SUMMARY_FIELDS).map(([section, name]) => [`workSummary.${section}`, name] as const),
]);

const REPLACED_NOTE = {
  "zh-TW": (name: string) => `${name}被後來的寫入取代；原本的內容保留在此事件。`,
  "en-US": (name: string) => `A later write replaced the ${name}; this event keeps the earlier text.`,
};

/** What a note says of its field, in both languages: it is shown as it was stored, whichever one its reader chose. */
export function textNote(field: string, sentence: typeof REPLACED_NOTE): string {
  const { "zh-TW": chinese, "en-US": english } = inEachLanguage((language) =>
    sentence[language](NOTED_TEXT_FIELDS.get(field)![language]),
  );
  return `${chinese} ${english}`;
}

/** A field before and after a write, each as it is stored. */
interface TextChange {
  field: string;
  previous: unknown;
  /** With nothing hidden, since hiding replaces no words; the marks go with what is hidden (`dropTextMarks`). */
  next: unknown;
  /** The write adds to the text, so the text it makes holds `previous`. */
  adds?: boolean;
  /** The write keeps `previous` itself, whoever wrote it. */
  noted?: boolean;
}

/** The sections of a work summary, before and after. */
export function sectionChanges(
  previous: Partial<WorkSummarySections> | undefined,
  next: Partial<WorkSummarySections>,
): TextChange[] {
  return (Object.keys(WORK_SUMMARY_FIELDS) as Array<keyof WorkSummarySections>).flatMap((section) =>
    next[section] === undefined
      ? []
      : [{ field: `workSummary.${section}`, previous: previous?.[section], next: next[section] }],
  );
}

/** The changes over a value nobody could read, whose own event keeps its text: any of them may take a person's words. */
export const overUnreadable = (changes: TextChange[], previous: UnreadableMark | undefined): TextChange[] =>
  previous ? changes.map((change) => ({ ...change, previous, noted: true })) : changes;

/** The names of the sections a request sent that hold what it sent. */
export const sectionsAsSent = (sent: Partial<WorkSummarySections>, held: WorkSummarySections): string[] =>
  sectionChanges(held, sent)
    .filter(({ previous, next }) => isDeepStrictEqual(previous, next))
    .map(({ field }) => field);

/** The verification, whose own history (`session_verification_updates`) keeps what a write replaces. */
export function verificationChange(
  previous: VerificationSummary | undefined,
  next: VerificationSummary | undefined,
): TextChange[] {
  return next === undefined || sameVerification(previous, next)
    ? []
    : [{ field: VERIFICATION, previous, next, noted: true }];
}

const itemsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined || value === "" ? [] : [value]).map((item) =>
    JSON.stringify(item),
  );
const DIGEST = 8;
const digestOf = (item: string) => createHash("sha256").update(item).digest("hex").slice(0, DIGEST);
const digestsIn = (mark = "") => new Set(mark.match(new RegExp(`.{${DIGEST}}`, "g")));
const quietOf = (field: string) => `${field}.quiet`;

/** What a write leaves of the mark of one field, and whether it takes away an item that is not proven an Agent's. */
function judgeField(mark: string | undefined, { previous, next, adds }: TextChange, byAgent: boolean) {
  const marked = digestsIn(mark);
  const isOwn = (item: string) => marked.has(digestOf(item));
  const [old, now] = [itemsOf(previous), itemsOf(next)];
  if (adds) return { mark: byAgent && old.every(isOwn) ? now.map(digestOf) : [], loses: false };
  const [before, after] = [new Set(old), new Set(now)];
  return {
    mark: [...after].filter((item) => (before.has(item) ? isOwn(item) : byAgent)).map(digestOf),
    loses: old.some((item) => !after.has(item) && !isOwn(item)),
  };
}

/** The changes with told(f), and mark'(f), for a write of `changes`. */
export function judgeText(
  marks: TextMarks,
  changes: readonly TextChange[],
  writer: TextSource | "import",
): { kept: TextChange[]; marks: TextMarks } {
  const after = new Map(Object.entries(marks));
  const put = (key: string, value: string, holds: boolean) => (holds ? after.set(key, value) : after.delete(key));
  const byAgent = writer === "agent";
  const kept = changes.filter((change) => {
    const { mark, loses } = judgeField(marks[change.field], change, byAgent);
    put(change.field, mark.join(""), mark.length > 0);
    // Where the field had never been written, there is no earlier answer to tell this one from.
    put(quietOf(change.field), "", byAgent && !loses && change.previous !== undefined);
    return byAgent && loses;
  });
  return { kept, marks: Object.fromEntries(after) };
}

/** The part of a Session's row the marks are in: the cell of the call that wrote it, whose entry they are a part of. */
export interface MarkedRow {
  request_fingerprint: string | null;
}

const entryIn = ({ request_fingerprint: cell }: MarkedRow) => (cell === null ? {} : readUpdateLogEntry(cell));

/** The marks in a row already read. An entry that cannot be read is left out: it proves nothing. */
export const textMarksIn = (row: MarkedRow): TextMarks =>
  Object.fromEntries(Object.entries(entryIn(row).marks ?? {}).filter(([, mark]) => typeof mark === "string"));

/** The marks, for a caller that has not read the Session's row. */
export const readTextMarks = (db: DatabaseSync, sessionId: string): TextMarks =>
  textMarksIn(
    db.prepare("SELECT request_fingerprint FROM sessions WHERE id = ?").get(sessionId) as unknown as MarkedRow,
  );

/**
 * Moves the marks of `row` as `judge` says. It keeps the print and the outcomes: a repeat of that call is known by them.
 * A cell nobody can read is left as it is, and without marks every text may be a person's.
 */
function moveTextMarks(
  db: DatabaseSync,
  sessionId: string,
  row: MarkedRow,
  judge: (before: TextMarks) => ReturnType<typeof judgeText>,
): TextChange[] {
  const before = textMarksIn(row);
  const { kept, marks } = judge(before);
  const { legacy, ...entry } = entryIn(row);
  if (legacy === undefined && JSON.stringify(marks) !== JSON.stringify(before)) {
    db.prepare("UPDATE sessions SET request_fingerprint = ? WHERE id = ?").run(
      updateLogEntryOf({ ...entry, marks }),
      sessionId,
    );
  }
  return kept;
}

/**
 * Once words of the Session are hidden: a mark of a short text could tell them, so none is left. A cell nobody can read
 * may hold one and proves no repeat, so it goes as a whole.
 */
export function dropTextMarks(db: DatabaseSync, sessionId: string): void {
  const cell = CELLS.sessions.request_fingerprint;
  db.prepare(
    `UPDATE sessions SET request_fingerprint = ${storedCaseSql("request_fingerprint", cell, {
      value: "json_remove(request_fingerprint, '$.marks')",
      absent: "request_fingerprint",
      unreadable: "NULL",
    })}
     WHERE id = ? AND ${storedCaseSql("request_fingerprint", cell, {
       value: "json_type(request_fingerprint, '$.marks') = 'object'",
       absent: "0",
       unreadable: "1",
     })}`,
  ).run(sessionId);
}

/** The same of each Session, in a database whose Sessions may be from before the cell. */
export function dropTextMarksOf(db: DatabaseSync, columns: ReadonlySet<string>, sessionIds: Iterable<string>): void {
  if (!columns.has("request_fingerprint")) return;
  for (const sessionId of sessionIds) dropTextMarks(db, sessionId);
}

/** The note that keeps `previous`: its summary is a fixed sentence, so a search finds none of the replaced words. */
const replacedTextNote = (field: string, previous: unknown) =>
  serverFact({
    type: "note",
    summary: textNote(field, REPLACED_NOTE),
    details: keptCopy(
      redactStoredValue({ field, previous, source: "agent" }, storedShape("work_events", "details_json")).value,
    ),
  });

/** Stores the texts an Agent's write replaces, and returns the fields it has to tell. */
export function noteReplacedText(
  db: DatabaseSync,
  sessionId: string,
  kept: readonly TextChange[],
  at: string,
): SessionSideEffects {
  for (const { field, previous, noted } of kept) {
    if (!noted) insertEvent(db, sessionId, replacedTextNote(field, previous), at);
  }
  return kept.length > 0 ? { replaced: kept.map(({ field }) => ({ field })) } : {};
}

/**
 * Inside the transaction of an update, before it keeps anything itself: moves the marks, and keeps what an Agent's
 * write replaces. A person's write replaces what its editor showed them. `session` is the row as this transaction read
 * it, with no write of its marks since.
 */
export function keepReplacedText(
  db: DatabaseSync,
  session: MarkedRow & { id: string },
  changes: readonly TextChange[],
  source: TextSource,
  at: string,
): SessionSideEffects {
  if (changes.length === 0) return {};
  const kept = moveTextMarks(db, session.id, session, (before) => judgeText(before, changes, source));
  return noteReplacedText(db, session.id, kept, at);
}

type StoredTexts = MarkedRow & { id: string } & Record<
    "title" | "summary" | "work_summary_json" | "verification_json",
    string | null
  >;

/** What each text field of a stored Session holds, as the write that stored it compared it. */
const textsIn = (row: StoredTexts) =>
  new Map<string, unknown>([
    ["title", row.title],
    ["summary", row.summary],
    [VERIFICATION, withoutWord(readVerification(row.verification_json), "history")],
    ...sectionChanges(undefined, withoutWord(readSections(row.work_summary_json), "history") ?? {}).map(
      ({ field, next }) => [field, next] as const,
    ),
  ]);

/**
 * Moves the marks of the Sessions an import wrote, once it has. An item it put there is in no mark, and one it left
 * stands as it did, so what the Session holds now is all this has to read.
 */
export function moveImportedMarks(db: DatabaseSync, sessionIds: Iterable<string>): void {
  const rows = db
    .prepare(
      `SELECT s.id, s.title, s.summary, s.work_summary_json, s.verification_json, s.request_fingerprint
       FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
       WHERE ${storedCaseSql("s.request_fingerprint", CELLS.sessions.request_fingerprint, {
         value: "json_type(s.request_fingerprint, '$.marks') = 'object'",
         absent: "0",
         unreadable: "0",
       })}`,
    )
    .all(idListJson(sessionIds)) as unknown as StoredTexts[];
  for (const row of rows) {
    const texts = textsIn(row);
    moveTextMarks(db, row.id, row, (before) => {
      const stands = Object.keys(before).map((field) => ({
        field,
        previous: texts.get(field),
        next: texts.get(field),
      }));
      return judgeText(before, stands, "import");
    });
  }
}

/** Whether the Session's last write was an Agent's of the verification, over an earlier one. */
function reverifiedLastByAgent(db: DatabaseSync, sessionId: string): boolean {
  const last = prepared(
    db,
    `SELECT u.source, u.previous_json IS NOT NULL AS replaces FROM ${throughIndex("idx_session_verification_updates_session", "u")}
     WHERE u.session_id = ? AND u.created_at = (SELECT updated_at FROM sessions WHERE id = ?)
     ORDER BY u.rowid DESC LIMIT 1`,
  ).get(sessionId, sessionId) as { source: string; replaces: number } | undefined;
  return last?.source === "agent" && last.replaces === 1;
}

/**
 * The text fields of which an Agent's write at the time of the Session's last one left an event; undefined where an
 * event of that time cannot be read, which may be one of any.
 */
function replacedLast(db: DatabaseSync, sessionId: string): string[] | undefined {
  const rows = prepared(
    db,
    `SELECT ${DETAIL_FIELD_SQL} AS field
     FROM ${throughIndex("idx_events_session_occurred", "e")}
     WHERE e.session_id = ? AND e.occurred_at = (SELECT updated_at FROM sessions WHERE id = ?)
       AND e.origin IS NOT NULL
       AND ${detailsCaseSql({
         value: `(${HISTORY_EVENT_SQL} AND json_extract(e.details_json, '$.source') = 'agent')`,
         absent: "0",
         unreadable: "1",
       })}`,
  ).all(sessionId, sessionId) as Array<{ field: unknown }>;
  const fields = rows.map(({ field }) => field);
  return isTexts(fields) ? fields : undefined;
}

/**
 * told(f) of the last write, for a call of an Agent that finds each of `fields` as it sends it: a call sent again, whose
 * answer was lost. With no write between the two the answer is the one the first had. `marks` are the Session's now.
 *
 *   told(f) ⟺ ∃ history event of f, an Agent's, at the time of the Session's last write ∧ ¬quiet(f)
 *
 * A verification has its own history, whose last row of that time is that event. An event of a whole document nobody
 * could read is one of each of its sections. O(events of that instant).
 */
export function toldAgain(
  db: DatabaseSync,
  sessionId: string,
  marks: TextMarks,
  fields: readonly string[],
): SessionSideEffects {
  const written = new Set(replacedLast(db, sessionId) ?? fields);
  if (fields.includes(VERIFICATION) && reverifiedLastByAgent(db, sessionId)) written.add(VERIFICATION);
  const replaced = fields
    .filter((field) => written.has(field) || written.has(field.split(".", 1)[0]!))
    .filter((field) => marks[quietOf(field)] === undefined)
    .map((field) => ({ field }));
  return replaced.length > 0 ? { replaced } : {};
}
