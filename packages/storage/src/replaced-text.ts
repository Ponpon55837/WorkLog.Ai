import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SessionSideEffects, VerificationSummary, WorkSummarySections } from "@work-intelligence/core";
import { inEachLanguage, type LanguageText } from "@work-intelligence/shared/language-error";
import { redactStoredValue } from "./secret-redaction.js";
import { insertEvent, serverFact } from "./server-facts.js";
import { sameVerification } from "./session-record-codecs.js";
import { readUpdateLogEntry, updateLogEntryOf } from "./session-text-writes.js";
import { storedShape } from "./stored-json-shapes.js";
import { keptCopy } from "./stored-value-limits.js";

/*
 * What a person wrote in a Session outlives the write of an Agent that replaces it (#747).
 *
 *   d(v)      = the first 16 hex digits of the SHA-256 of v as JSON
 *   mark(s,f) = d of what an Agent's write here made of the field f of the Session s
 *   own(w,f)  ⟺ d(old(f)) = mark(s,f)
 *   kept(w,f) ⟺ w is an Agent's ∧ old(f) ≠ new(f) ∧ old(f) holds words ∧ ¬own(w,f) ∧ w does not only add to f
 *   mark'(s,f) = d(new(f))   ⟺ own(w,f) ∨ new(f) holds no item of old(f), a text being one item
 *              = mark(s,f)   otherwise
 *   kept(w,f) ⟹ a history event { field: f, previous: old(f) } ∧ f is told
 *
 * A mark is only of this computer: no file has it and no import writes it. So whoever else changed a text, by whatever
 * way, leaves it without its proof, and the one way to be wrong is to keep a text once more. The verification has a
 * history table of its own, so of it only the telling is decided here.
 */

/** Whether the write leaves a decision out that may be a person's. */
export const replacesDecisions = ({ replaced = [] }: SessionSideEffects): boolean =>
  replaced.some(({ field }) => field === "workSummary.decisions");

export type TextSource = "agent" | "web";
/** mark(s, f) by field. */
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
  /** With nothing hidden, since hiding replaces no words. */
  next: unknown;
  /** What the write stores, where it hides a part of `next`. */
  stored?: unknown;
  /** The write adds to the text, so the text it makes holds `previous`. */
  adds?: boolean;
  /** The write keeps `previous` itself, whoever wrote it. */
  noted?: boolean;
}

/** The sections of a work summary, before and after; a section never stored holds nothing. */
export function sectionChanges(
  previous: Partial<WorkSummarySections> | undefined,
  next: Partial<WorkSummarySections>,
  stored: Partial<WorkSummarySections> = next,
): TextChange[] {
  return (Object.keys(WORK_SUMMARY_FIELDS) as Array<keyof WorkSummarySections>).flatMap((section) =>
    next[section] === undefined
      ? []
      : [
          {
            field: `workSummary.${section}`,
            previous: previous?.[section] ?? [],
            next: next[section],
            stored: stored[section],
          },
        ],
  );
}

/** The verification, whose own history (`session_verification_updates`) keeps what a write replaces. */
export function verificationChange(
  previous: VerificationSummary | undefined,
  next: VerificationSummary | undefined,
  stored = next,
): TextChange[] {
  return next === undefined || sameVerification(previous, next)
    ? []
    : [{ field: VERIFICATION, previous, next, stored, noted: true }];
}

const itemsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined || value === "" ? [] : [value]).map((item) =>
    JSON.stringify(item),
  );
const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/** kept(w, f) and mark'(s, f) for an Agent's write of `changes`. */
export function judgeText(marks: TextMarks, changes: readonly TextChange[]): { kept: TextChange[]; marks: TextMarks } {
  const after = new Map(Object.entries(marks));
  const kept = changes.filter(({ field, previous, next, stored = next, adds = false }) => {
    const [old, now] = [itemsOf(previous), new Set(itemsOf(next))];
    const own = old.length === 0 || digestOf(previous) === marks[field];
    if (own || !(adds || old.some((item) => now.has(item)))) after.set(field, digestOf(stored));
    return !own && !adds && JSON.stringify(previous) !== JSON.stringify(next);
  });
  return { kept, marks: Object.fromEntries(after) };
}

/** The cell `sessions.request_fingerprint`, whose entry the marks are a part of. */
function readCell(db: DatabaseSync, sessionId: string) {
  const row = db.prepare("SELECT request_fingerprint AS cell FROM sessions WHERE id = ?").get(sessionId) as {
    cell: string | null;
  };
  return row.cell === null ? {} : readUpdateLogEntry(row.cell);
}

export const readTextMarks = (db: DatabaseSync, sessionId: string): TextMarks => readCell(db, sessionId).marks ?? {};

/** Keeps the print and the outcomes the cell has: a repeat of the call that wrote the Session is known by them. */
function storeTextMarks(db: DatabaseSync, sessionId: string, marks: TextMarks): void {
  const { legacy: _noEntry, ...entry } = readCell(db, sessionId);
  db.prepare("UPDATE sessions SET request_fingerprint = ? WHERE id = ?").run(
    updateLogEntryOf({ ...entry, marks }),
    sessionId,
  );
}

/** Once words of the Session are hidden: a mark of a short text could tell them, so none is left. */
export function dropTextMarks(db: DatabaseSync, sessionId: string): void {
  db.prepare(
    `UPDATE sessions SET request_fingerprint = json_remove(request_fingerprint, '$.marks')
     WHERE id = ? AND CASE WHEN json_valid(request_fingerprint) THEN json_type(request_fingerprint, '$.marks') END = 'object'`,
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
 * Inside the transaction of an update, before it keeps anything itself: keeps what an Agent's write replaces and moves
 * the marks. A person's write replaces what its editor showed them, and leaves the marks to tell that the text is no
 * longer the Agent's.
 */
export function keepReplacedText(
  db: DatabaseSync,
  sessionId: string,
  changes: readonly TextChange[],
  source: TextSource,
  at: string,
): SessionSideEffects {
  if (source === "web" || changes.length === 0) return {};
  const before = readTextMarks(db, sessionId);
  const { kept, marks } = judgeText(before, changes);
  if (JSON.stringify(marks) !== JSON.stringify(before)) storeTextMarks(db, sessionId, marks);
  return noteReplacedText(db, sessionId, kept, at);
}
