import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { importedForm } from "./project-data-stored-lists.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { redactStoredValue } from "./secret-redaction.js";
import { insertEvent, serverFact } from "./server-facts.js";
import { storedShape } from "./stored-json-shapes.js";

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

const SESSIONS_SQL = `SELECT s.id, s.checkout, ${NOTED_COLUMNS.map((column) => `s.${column}`).join(", ")}
  FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`;

const readSessions = (db: DatabaseSync, ids: Iterable<string>) =>
  db.prepare(SESSIONS_SQL).iterate(idListJson(ids)) as Iterable<ProjectDataRow>;

const differs = ({ was, is }: Replaced, columns: readonly string[]) =>
  columns.some((column) => was[column] !== null && was[column] !== is[column]);

/** The Sessions with a replaced value; text that only today's masking rules change was not replaced. */
function replacedSessions(db: DatabaseSync, before: ReadonlyMap<string, ProjectDataRow>): Replaced[] {
  const replaced: Replaced[] = [];
  for (const is of readSessions(db, before.keys())) {
    const was = before.get(String(is.id))!;
    if (!differs({ was, is }, NOTED_COLUMNS)) continue;
    const pair = { was: importedForm("sessions", was).row, is };
    if (differs(pair, NOTED_COLUMNS)) replaced.push(pair);
  }
  return replaced;
}

const heldKey = (sessionId: unknown, field: string, value: unknown) => JSON.stringify([sessionId, field, value]);

/** The values the notes of these Sessions hold; what an Agent said of itself is no history of the record. */
function heldInNotes(db: DatabaseSync, sessionIds: Iterable<string>): Set<string> {
  const held = new Set<string>();
  const notes = db
    .prepare(
      `SELECT e.session_id, e.details_json FROM ${byIdList("idx_events_session_occurred", "e")} ON e.session_id = ids.value
       WHERE e.origin IS NOT NULL AND json_valid(e.details_json)
         AND json_extract(e.details_json, '$.field') IN (SELECT value FROM json_each(?))`,
    )
    .iterate(idListJson(sessionIds), NOTED_FIELDS) as Iterable<{ session_id: string; details_json: string }>;
  for (const note of notes) {
    const details = JSON.parse(note.details_json) as Details;
    const { field, held: valuesOf } = VALUE_OF_FIELD.get(String(details.field))!;
    for (const value of valuesOf(details)) held.add(heldKey(note.session_id, field, value));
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
 * Keeps the values of a Session that an import replaced and that no note holds, in the transaction of the import and once
 * the file's own notes are in. With H the values the notes hold, and old and new the Session before and after:
 *
 *   H' = H ∪ { (field, old) : old ≠ NULL ∧ old ≠ new ∧ (field, old) ∉ H }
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
  for (const pair of replaced) {
    const sessionId = String(pair.was.id);
    for (const value of NOTED_VALUES) {
      if (!differs(pair, value.columns)) continue;
      const details = redactStoredValue(
        { field: value.field, ...value.details(pair), source: "import" } as Details,
        storedShape("work_events", "details_json"),
      ).value;
      if (held.has(heldKey(sessionId, value.field, value.held(details)[0]))) continue;
      insertEvent(db, sessionId, serverFact({ type: "note", summary: value.summary, details, occurredAt: at }), at);
    }
  }
}
