import type { DatabaseSync } from "node:sqlite";
import { decode, cutToItems, listTextOf, privateStretchesOf, type ProjectDataRow } from "@work-intelligence/core";
import { importedForm } from "./project-data-stored-lists.js";
import { sessionNotInProgressSql } from "./query/session-index-sql.js";
import { byIdList, idListJson, SESSION_EVENTS_FROM } from "./query/single-candidate.js";
import { NOTED_TEXT_FIELDS, textNote } from "./replaced-text.js";
import { redactJsonText, redactStoredText, redactStoredValue, type CopiedBlocks } from "./secret-redaction.js";
import { DETAIL_FIELD_SQL, HISTORY_EVENT_SQL, insertServerFacts, serverFact, type ServerFact } from "./server-facts.js";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";
import { storedShape } from "./stored-json-shapes.js";
import { keptCopy } from "./stored-value-limits.js";
import { isUnreadableSummary } from "./summary-lists.js";

type Details = Record<string, unknown>;
const SECTION = "workSummary.";

/** A Session before and after the import, both as an import stores them. */
interface Replaced {
  was: ProjectDataRow;
  is: ProjectDataRow;
}

/** A value of a Session whose history is its notes. */
interface NotedValue {
  field: string;
  columns: readonly string[];
  summary: string;
  details: (replaced: Replaced) => Details;
  /** The values a note of this field holds, the replaced one first. */
  held: (details: Details) => readonly unknown[];
}

/** The sections of a work summary (`workSummary.x`), each read as a column of the Session: its list as JSON text. */
const SECTION_COLUMNS = [...NOTED_TEXT_FIELDS.keys()].filter((field) => field.startsWith(SECTION));
const listIn = (row: ProjectDataRow, column: string) =>
  row[column] === null ? [] : (JSON.parse(String(row[column])) as string[]);

const replacedAndNext = ({ previous, next }: Details) => [previous, next];

/** Where a commit was seen is each computer's own, so the same commit and branch are the same value. */
const commitAndBranch = (git: unknown) => {
  const { commitSha, branch } = (git ?? {}) as { commitSha?: unknown; branch?: unknown };
  return [commitSha ?? null, branch ?? null];
};

const IMPORTED_NOTE = {
  "zh-TW": (name: string) => `匯入時${name}改為檔案的內容；原本的內容保留在此事件。`,
  "en-US": (name: string) => `The import replaced the ${name} with the file's; this event keeps the earlier text.`,
};

/** The notes are those of a correction made on this computer (`SessionRecordService`), with the import as their source. */
const NOTED_VALUES: readonly NotedValue[] = [
  {
    field: "title",
    columns: ["title"],
    summary: "匯入時標題改為檔案的標題；原本的標題保留在此事件。",
    details: ({ was, is }) => ({ previous: was.title, next: is.title }),
    held: replacedAndNext,
  },
  {
    field: "summary",
    columns: ["summary"],
    summary: textNote("summary", IMPORTED_NOTE),
    details: ({ was }) => ({ previous: was.summary }),
    held: ({ previous }) => [previous],
  },
  ...SECTION_COLUMNS.map((field) => ({
    field,
    columns: [field],
    summary: textNote(field, IMPORTED_NOTE),
    details: ({ was }: Replaced) => ({ previous: listIn(was, field) }),
    held: ({ previous }: Details) => [previous],
  })),
  {
    field: "completedAt",
    columns: ["completed_at"],
    summary: "匯入時完成時間改為檔案的時間；原本的時間保留在此事件。",
    details: ({ was, is }) => ({ previous: was.completed_at, next: is.completed_at }),
    held: replacedAndNext,
  },
  {
    field: "startedAt",
    columns: ["started_at"],
    summary: "匯入時開始時間改為檔案的時間；原本的時間保留在此事件。",
    details: ({ was, is }) => ({ previous: was.started_at, next: is.started_at }),
    held: replacedAndNext,
  },
  {
    field: "git",
    columns: ["commit_sha", "git_branch"],
    summary: "匯入時 Git 資訊改為檔案的內容；原本的值保留在此事件。",
    details: ({ was, is }) => ({
      previous: { commitSha: was.commit_sha, branch: was.git_branch, checkout: was.checkout },
      claimed: { commitSha: is.commit_sha, branch: is.git_branch },
    }),
    held: ({ previous, claimed, observed }) => [previous, claimed, observed].map(commitAndBranch),
  },
];

const VALUE_OF_FIELD = new Map(NOTED_VALUES.map((value) => [value.field, value]));
const NOTED_FIELDS = JSON.stringify([...VALUE_OF_FIELD.keys()]);
const NOTED_COLUMNS = NOTED_VALUES.flatMap((value) => value.columns);
const STORED_COLUMNS = [...NOTED_COLUMNS.filter((column) => !SECTION_COLUMNS.includes(column)), "work_summary_json"];

/** The completion time of a start record is only when it was written, so such a record has none to tell. */
const valueOf = (column: string) =>
  column === "completed_at"
    ? `CASE WHEN ${sessionNotInProgressSql("s.")} THEN s.completed_at END AS completed_at`
    : `s.${column}`;

const SESSIONS_SQL = `SELECT s.id, s.checkout, ${STORED_COLUMNS.map(valueOf).join(", ")}
  FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`;

const readSessions = (db: DatabaseSync, ids: Iterable<string>) =>
  db.prepare(SESSIONS_SQL).iterate(idListJson(ids)) as Iterable<ProjectDataRow>;

const differs = ({ was, is }: Replaced, columns: readonly string[]) =>
  columns.some((column) => was[column] !== null && was[column] !== is[column]);

/** The row with each section of its work summary as a column; an empty one holds no text, so it is NULL. */
function withSections(row: ProjectDataRow): ProjectDataRow {
  const summary: Details =
    withoutWord(decode(CELLS.sessions.work_summary_json, row.work_summary_json as string | null), "history") ?? {};
  const sections = SECTION_COLUMNS.map((column) => {
    const items = summary[column.slice(SECTION.length)];
    return [column, Array.isArray(items) && items.length > 0 ? JSON.stringify(items) : null];
  });
  return { ...row, ...Object.fromEntries(sections) };
}

/**
 * What the history of a text may not show beside `shown`, the text as the Session has it: with S the stretches the
 * private tags of an old text may cover (`privateStretchesOf`), { s ∈ S : s does not occur in `shown` }. Whether such a
 * stretch was hidden or worded anew cannot be told from the two texts, so it counts as hidden. What is left of a tag is
 * in the text as it stands. A list is read as one text, as its editor shows it.
 */
const unseenBeside =
  (shown: string): CopiedBlocks =>
  (items) => {
    const text = listTextOf(items);
    const unseen = privateStretchesOf(text).filter(({ start, end }) => !shown.includes(text.slice(start, end)));
    return cutToItems(
      items,
      unseen.map(({ start, end }) => [start, end] as const),
    );
  };

/** The Session before the import as a note of it may tell it: masked as an import masks it, and hidden where `is` hides. */
function tellable(was: ProjectDataRow, is: ProjectDataRow): ProjectDataRow {
  const row = withSections(importedForm("sessions", was).row);
  for (const column of ["title", "summary"])
    row[column] = redactStoredText(String(row[column]), undefined, unseenBeside(String(is[column]))).value;
  for (const column of SECTION_COLUMNS) {
    if (row[column] !== null)
      row[column] = redactJsonText(String(row[column]), undefined, unseenBeside(listTextOf(listIn(is, column)))).value;
  }
  return row;
}

/** The Sessions with a replaced value; text that only masking or hiding changes was not replaced. */
function replacedSessions(db: DatabaseSync, before: ReadonlyMap<string, ProjectDataRow>): Replaced[] {
  const replaced: Replaced[] = [];
  for (const stored of readSessions(db, before.keys())) {
    const was = before.get(String(stored.id))!;
    if (!differs({ was, is: stored }, STORED_COLUMNS)) continue;
    const is = withSections(stored);
    const pair = { was: tellable(was, is), is };
    if (differs(pair, NOTED_COLUMNS)) replaced.push(pair);
  }
  return replaced;
}

/** The details of a note as today's rules store them. */
const maskedDetails = (details: Details): Details =>
  redactStoredValue(details, storedShape("work_events", "details_json")).value;

const heldKey = (sessionId: unknown, field: string, value: unknown) => JSON.stringify([sessionId, field, value]);

/**
 * The values the notes of these Sessions hold, masked as the value they are compared with; what an Agent said of itself is
 * no history of the record. SQL alone reads the text of a note: a name it holds twice has one value there and another in
 * `JSON.parse`.
 */
function heldInNotes(db: DatabaseSync, sessionIds: Iterable<string>): Set<string> {
  const held = new Set<string>();
  const notes = db
    .prepare(
      `SELECT e.session_id AS sessionId, json_extract(e.details_json, '$.field', '$.previous', '$.next', '$.claimed', '$.observed') AS told
       FROM ${byIdList("idx_events_session_occurred", "e")} ON e.session_id = ids.value
       WHERE ${HISTORY_EVENT_SQL} AND ${DETAIL_FIELD_SQL} IN (SELECT value FROM json_each(?))`,
    )
    .iterate(idListJson(sessionIds), NOTED_FIELDS) as Iterable<{ sessionId: string; told: string }>;
  for (const { sessionId, told } of notes) {
    const [name, previous, next, claimed, observed] = JSON.parse(told) as [string, ...unknown[]];
    const { field, held: valuesOf } = VALUE_OF_FIELD.get(name)!;
    const details = maskedDetails({ field, previous, next, claimed, observed });
    for (const value of valuesOf(details)) held.add(heldKey(sessionId, field, value));
  }
  return held;
}

/** The Sessions an import updates, read before its first write. */
export function sessionsBeforeImport(db: DatabaseSync, ids: Iterable<string>): ReadonlyMap<string, ProjectDataRow> {
  const before = new Map<string, ProjectDataRow>();
  for (const row of readSessions(db, ids)) before.set(String(row.id), row);
  return before;
}

/**
 * Hides in the text history of these Sessions what the text shows no more, whichever write left the entry e: every
 * stretch the private tags of e's texts may cover then occurs in the text. `ids` are the Sessions the import updates or
 * adds an event to: a text or an entry of the file can each hide what the other still shows. A write on this computer
 * never calls this, since a block it only worded anew would go too; it hides the blocks its user selected
 * (`hideSessionCopies`). What a work summary nobody can read shows is not known, so it hides nothing.
 * O(events of those Sessions).
 */
export function hideInTextHistory(db: DatabaseSync, ids: readonly string[]): void {
  const unreadable: string[] = [];
  for (const row of readSessions(db, ids))
    if (isUnreadableSummary(row.work_summary_json)) unreadable.push(String(row.id));
  const entries = db
    .prepare(
      `SELECT id, details, CASE field WHEN 'title' THEN title WHEN 'summary' THEN summary
              ELSE (SELECT json_group_array(value) FROM json_each(work_summary_json, '$' || substr(field, ${SECTION.length})))
              END AS shown, field
       FROM (SELECT e.id, e.details_json AS details, ${DETAIL_FIELD_SQL} AS field,
                    s.title, s.summary, s.work_summary_json
             FROM ${SESSION_EVENTS_FROM} WHERE ${HISTORY_EVENT_SQL}
               AND (${DETAIL_FIELD_SQL} IN ('title', 'summary')
                    OR s.id NOT IN (SELECT value FROM json_each(?))))
       WHERE field IN (SELECT value FROM json_each(?))`,
    )
    .iterate(idListJson(ids), idListJson(unreadable), JSON.stringify([...NOTED_TEXT_FIELDS.keys()])) as Iterable<{
    id: string;
    details: string;
    shown: string;
    field: string;
  }>;
  const changed: Array<[details: string, id: string]> = [];
  for (const { id, details, shown, field } of entries) {
    const text = field.startsWith(SECTION) ? listTextOf(JSON.parse(shown) as string[]) : shown;
    const hidden = redactJsonText(details, storedShape("work_events", "details_json"), unseenBeside(text)).value;
    if (hidden !== details) changed.push([hidden, id]);
  }
  const update = db.prepare("UPDATE work_events SET details_json = ? WHERE id = ?");
  for (const [details, id] of changed) update.run(details, id);
}

/**
 * Keeps the values of a Session that an import replaced and that no note holds, in the transaction of the import and once
 * the file's own notes are in. With H the values the notes hold, and old and new the Session before and after:
 *
 *   H' = H ∪ { (field, hide(old, new)) : old ≠ NULL ∧ hide(old, new) ≠ new ∧ (field, hide(old, new)) ∉ H }
 *
 * O(replaced Sessions + their notes). The other values with a history (verification, evidence, Knowledge, pages) are in it
 * from the write that made them, so an import has nothing to add there.
 */
export function noteReplacedValues(db: DatabaseSync, before: ReadonlyMap<string, ProjectDataRow>, at: string): void {
  const replaced = replacedSessions(db, before);
  const held = heldInNotes(
    db,
    replaced.map(({ was }) => String(was.id)),
  );
  const notes: Array<{ sessionId: string; fact: ServerFact }> = [];
  for (const pair of replaced) {
    const sessionId = String(pair.was.id);
    for (const value of NOTED_VALUES) {
      if (!differs(pair, value.columns)) continue;
      const details = keptCopy(maskedDetails({ field: value.field, ...value.details(pair), source: "import" }));
      if (held.has(heldKey(sessionId, value.field, value.held(details)[0]))) continue;
      notes.push({ sessionId, fact: serverFact({ type: "note", summary: value.summary, details }) });
    }
  }
  insertServerFacts(db, notes, at);
}
