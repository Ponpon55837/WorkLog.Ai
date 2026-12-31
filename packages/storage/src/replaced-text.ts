import type { DatabaseSync } from "node:sqlite";
import type { SessionSideEffects, VerificationSummary, WorkSummarySections } from "@work-intelligence/core";
import { inEachLanguage, type LanguageText } from "@work-intelligence/shared/language-error";
import { redactStoredValue } from "./secret-redaction.js";
import { HISTORY_EVENT_SQL, insertEvent, serverFact } from "./server-facts.js";
import { sameVerification } from "./session-record-codecs.js";
import { storedShape } from "./stored-json-shapes.js";
import { keptCopy } from "./stored-value-limits.js";

/*
 * What a person wrote in a Session outlives the write that replaces it (#747).
 *
 *   a(w)   = who writes: agent | web | import
 *   A(s,f) = who wrote the text the field f of the Session s holds
 *          = the source of the last history event of f     server's own, with a source
 *          = unknown                                      the event has none, is imported or is of an import; or f has no
 *                                                         event and an update of s does not say who made it (before 1.8)
 *          = agent                                        otherwise: who made the record
 *   handover(w,f) ⟺ old(f) ≠ new(f) ∧ A(s,f) ≠ a(w)
 *   handover(w,f) ⟹ a history event { field: f, previous: old(f), source: a(w) } ∧ (a(w) = agent ⟹ f is told)
 *
 * An event is written only at a handover, so the last one always names the current author. Who replaces their own words
 * leaves none. The verification has a table of its own for both.
 */

export type TextSource = "agent" | "web";
type Author = TextSource | "unknown";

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

/** A field before and after a write, each as it is stored; `next` with nothing hidden, since hiding replaces no words. */
interface TextChange {
  field: string;
  previous: unknown;
  next: unknown;
  /** The write keeps `previous` itself, whoever wrote it. */
  noted?: boolean;
}

/** The sections of a work summary, before and after; a section never stored holds nothing. */
export function sectionChanges(
  previous: Partial<WorkSummarySections> | undefined,
  next: Partial<WorkSummarySections>,
): TextChange[] {
  return (Object.keys(WORK_SUMMARY_FIELDS) as Array<keyof WorkSummarySections>).flatMap((section) =>
    next[section] === undefined
      ? []
      : [{ field: `workSummary.${section}`, previous: previous?.[section] ?? [], next: next[section] }],
  );
}

/** The verification, whose own history (`session_verification_updates`) keeps what a write replaces. */
export function verificationChange(
  previous: VerificationSummary | undefined,
  next: VerificationSummary | undefined,
): TextChange[] {
  return next === undefined || sameVerification(previous, next)
    ? []
    : [{ field: VERIFICATION, previous, next, noted: true }];
}

type HistoryEvent = {
  field: unknown;
  source: unknown;
  /** The text the write stored, where its note says it (a title's). */
  next: unknown;
  origin: unknown;
};

const authorOf = ({ origin, source }: HistoryEvent): Author =>
  origin === "server" && (source === "agent" || source === "web") ? source : "unknown";

const unsaid = (table: string, column: string) =>
  `SELECT 1 FROM ${table} WHERE session_id = @sessionId
     AND CASE WHEN json_valid(${column}) THEN json_type(${column}, '$.source') IS NULL ELSE 1 END`;

/** Whether an update of the Session's text is of a version that did not keep who made it. */
function hasUnsaidUpdate(db: DatabaseSync, sessionId: string): boolean {
  const row = db
    .prepare(
      `SELECT EXISTS (${unsaid("session_summary_updates", "summary")}
         UNION ALL ${unsaid("session_work_summary_updates", "work_summary_json")}) AS found`,
    )
    .get({ sessionId }) as { found: number };
  return row.found === 1;
}

/** A(s, f) for the fields of the Session as they stand, read once: O(events of the Session). */
function authorsOf(db: DatabaseSync, sessionId: string): (change: TextChange) => Author {
  const events = db
    .prepare(
      `SELECT json_extract(e.details_json, '$.field') AS field, json_extract(e.details_json, '$.source') AS source,
              json_extract(e.details_json, '$.next') AS next, e.origin
       FROM work_events e WHERE e.session_id = ? AND ${HISTORY_EVENT_SQL} ORDER BY e.rowid`,
    )
    .all(sessionId) as HistoryEvent[];
  const last = new Map(events.map((event) => [event.field, event]));
  const checked = db
    .prepare("SELECT source FROM session_verification_updates WHERE session_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(sessionId) as { source: TextSource } | undefined;
  let first: Author | undefined;
  return ({ field, previous }) => {
    if (field === VERIFICATION) return checked?.source ?? "agent";
    const event = last.get(field);
    // An import that finds the text it replaces in a note leaves none, so the text is then not the one the note stored.
    if (event) return event.next === null || event.next === previous ? authorOf(event) : "unknown";
    // Every version left a note of a title it replaced.
    if (field === "title") return "agent";
    return (first ??= hasUnsaidUpdate(db, sessionId) ? "unknown" : "agent");
  };
}

/** The note that keeps `previous`: its summary is a fixed sentence, so a search finds none of the replaced words. */
const replacedTextNote = (field: string, previous: unknown, source: TextSource) =>
  serverFact({
    type: "note",
    summary: textNote(field, REPLACED_NOTE),
    details: keptCopy(redactStoredValue({ field, previous, source }, storedShape("work_events", "details_json")).value),
  });

/**
 * Inside the transaction of a write, before the write keeps anything itself: keeps the text of every handover among
 * `changes`, and returns the fields an Agent's write has to tell. Nothing is read when nothing changed.
 */
export function keepReplacedText(
  db: DatabaseSync,
  sessionId: string,
  changes: readonly TextChange[],
  source: TextSource,
  at: string,
): SessionSideEffects {
  const changed = changes.filter(({ previous, next }) => JSON.stringify(previous) !== JSON.stringify(next));
  if (changed.length === 0) return {};
  const author = authorsOf(db, sessionId);
  const handed = changed.flatMap((change) => {
    const by = author(change);
    return by === source ? [] : [{ ...change, by }];
  });
  for (const { field, previous, noted } of handed) {
    if (!noted) insertEvent(db, sessionId, replacedTextNote(field, previous, source), at);
  }
  if (source === "web" || handed.length === 0) return {};
  return { replaced: handed.map(({ field, by }) => ({ field, ...(by === "unknown" ? { author: by } : {}) })) };
}
