import type { DatabaseSync } from "node:sqlite";
import { privateStretchesOf, type ProjectDataRow } from "@work-intelligence/core";
import { importedForm } from "./project-data-stored-lists.js";
import { sessionNotInProgressSql } from "./query/session-index-sql.js";
import { byIdList, idListJson, SESSION_EVENTS_FROM } from "./query/single-candidate.js";
import { redactJsonText, redactStoredText, redactStoredValue, type CopiedBlocks } from "./secret-redaction.js";
import { HISTORY_EVENT_SQL, insertServerFacts, serverFact, type ServerFact } from "./server-facts.js";
import { storedShape } from "./stored-json-shapes.js";
import { keptCopy } from "./stored-value-limits.js";

type Details = Record<string, unknown>;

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

const replacedAndNext = ({ previous, next }: Details) => [previous, next];

/** Where a commit was seen is each computer's own, so the same commit and branch are the same value. */
const commitAndBranch = (git: unknown) => {
  const { commitSha, branch } = (git ?? {}) as { commitSha?: unknown; branch?: unknown };
  return [commitSha ?? null, branch ?? null];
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

/** The completion time of a start record is only when it was written, so such a record has none to tell. */
const valueOf = (column: string) =>
  column === "completed_at"
    ? `CASE WHEN ${sessionNotInProgressSql("s.")} THEN s.completed_at END AS completed_at`
    : `s.${column}`;

const SESSIONS_SQL = `SELECT s.id, s.checkout, ${NOTED_COLUMNS.map(valueOf).join(", ")}
  FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`;

const readSessions = (db: DatabaseSync, ids: Iterable<string>) =>
  db.prepare(SESSIONS_SQL).iterate(idListJson(ids)) as Iterable<ProjectDataRow>;

const differs = ({ was, is }: Replaced, columns: readonly string[]) =>
  columns.some((column) => was[column] !== null && was[column] !== is[column]);

/**
 * What a history may not show beside a Session titled `title`: with S the stretches the private tags of a text may cover
 * (`privateStretchesOf`), { s ∈ S : s does not occur in `title` }. Whether such a stretch was hidden or worded anew cannot
 * be told from the two texts, so it counts as hidden. What is left of a tag is in the title as it stands.
 */
const unseenBeside =
  (title: string): CopiedBlocks =>
  (items) =>
    items.map((item) =>
      privateStretchesOf(item)
        .filter(({ start, end }) => !title.includes(item.slice(start, end)))
        .map(({ start, end }) => [start, end] as const),
    );

/** The Session before the import as a note of it may tell it: masked as an import masks it, and hidden where `is` hides. */
function tellable(was: ProjectDataRow, is: ProjectDataRow): ProjectDataRow {
  const { row } = importedForm("sessions", was);
  return { ...row, title: redactStoredText(String(row.title), undefined, unseenBeside(String(is.title))).value };
}

/** The Sessions with a replaced value; text that only masking or hiding changes was not replaced. */
function replacedSessions(db: DatabaseSync, before: ReadonlyMap<string, ProjectDataRow>): Replaced[] {
  const replaced: Replaced[] = [];
  for (const is of readSessions(db, before.keys())) {
    const was = before.get(String(is.id))!;
    if (!differs({ was, is }, NOTED_COLUMNS)) continue;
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
       WHERE ${HISTORY_EVENT_SQL} AND json_extract(e.details_json, '$.field') IN (SELECT value FROM json_each(?))`,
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
 * Hides in the title history of these Sessions what their title shows no more, whichever write left the entry e: every
 * stretch the private tags of e's texts may cover then occurs in the title. `ids` are the Sessions the import updates or
 * adds an event to: a title or an entry of the file can each hide what the other still shows. A write on this computer
 * never calls this, since a block it only worded anew would go too; it hides the blocks its user selected
 * (`hideSessionCopies`). O(events of those Sessions).
 */
export function hideInTitleHistory(db: DatabaseSync, ids: Iterable<string>): void {
  const entries = db
    .prepare(
      `SELECT e.id, e.details_json AS details, s.title FROM ${SESSION_EVENTS_FROM}
       WHERE ${HISTORY_EVENT_SQL} AND json_extract(e.details_json, '$.field') = 'title'`,
    )
    .all(idListJson(ids)) as Array<{ id: string; details: string; title: string }>;
  const update = db.prepare("UPDATE work_events SET details_json = ? WHERE id = ?");
  for (const { id, details, title } of entries) {
    const hidden = redactJsonText(details, storedShape("work_events", "details_json"), unseenBeside(title)).value;
    if (hidden !== details) update.run(hidden, id);
  }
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
      const details = maskedDetails({ field: value.field, ...value.details(pair), source: "import" });
      if (held.has(heldKey(sessionId, value.field, value.held(details)[0]))) continue;
      notes.push({ sessionId, fact: serverFact({ type: "note", summary: value.summary, details: keptCopy(details) }) });
    }
  }
  insertServerFacts(db, notes, at);
}
