/**
 * The one rule of Knowledge reports. Only facts are stored (who said a record was right or wrong, and which
 * contradictions a person had seen); what is confirmed and what is in doubt is computed when it is read.
 *
 *   valid(f)        ⟺ f is not withdrawn ∧ its Session is neither voided nor gone (a person's report has no Session)
 *   time(f)         = the completion of its Session, or for a person the stored time
 *   contradicted(k) ⟺ ∃ valid contradiction d that no valid confirmation of k saw
 *   c saw d         ⟺ d's Session is in c's `seen`. A person and an Agent review saw what was valid then; a Session's
 *                     use saw nothing. A report from before `seen_json` (NULL) saw what is not later than its own time
 *   unsupported(k)  ⟺ k is active ∧ the Session it came from is voided ∧ no confirmation of k counts ∧ no convention mark
 *   in doubt(k)     ⟺ contradicted(k) ∨ unsupported(k)
 *
 * A Session that says both is a conflict: neither row counts, and the contradiction stands until it is settled.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  KNOWLEDGE_REVIEW_SESSIONS_MAX,
  PROJECT_DATA_EXPORT_COLUMNS,
  type KnowledgeReview,
  type KnowledgeSourceState,
  type ProjectDataRow,
  type ProjectDataValue,
  type Unreadable,
} from "@work-intelligence/core";
import { readInstant } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { CONVENTION_MARK_SQL } from "./query/knowledge-index-sql.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { LIVE_FEEDBACK_SQL, SESSION_STANDS_SQL, SOURCE_STATE_SQL, sessionStands } from "./query/validity.js";
import { CELLS } from "./stored-cells.js";
import { readFields } from "./stored-fields.js";
import { withoutWord } from "./stored-json.js";
import { storedCaseSql, storedEntriesSql } from "./stored-cell-sql.js";

const DERIVED_KNOWLEDGE_COLUMNS = ["last_confirmed_at", "last_confirmed_session_id", "review_json"] as const;

/**
 * The columns of `KNOWLEDGE_DOUBT_SQL`, read through `reviewJsonOf` and `knowledgeDoubtOf`; before migration 81 there is
 * no `source_state`.
 */
export type KnowledgeDoubtRow = {
  review_json?: string | null;
  source_state?: string | null;
};

/** `source_state`: NULL while the source is in order. `unsupported` is 1 ⟺ unsupported(k), which only a voided source causes. */
type StoredSourceState =
  | { state: "voided"; unsupported: 0 | 1; sessionId: string; at: string; replaced: KnowledgeReview["replaced"] | null }
  | { state: "verification_failed" | "unreadable"; unsupported: 0; sessionId: string; at: null; replaced: null };

/** The answers as a read returns them: `last_confirmation` and the doubt, or before migration 81 the columns. */
export type KnowledgeAnswerRow = KnowledgeDoubtRow & {
  last_confirmation?: string | null;
  last_confirmed_at?: string | null;
  last_confirmed_session_id?: string | null;
};

/** What a Session's report changed: `used` ⟺ this kind was already corrected away once, and nothing is written. */
export type SessionReportOutcome = "recorded" | "repeated" | "corrected" | "used";

/** A Session as the rule reads it in memory. */
export interface ReportSession {
  completed_at?: ProjectDataValue;
  voided_at?: ProjectDataValue;
}

export type ReportRow = Partial<
  Record<"knowledge_id" | "session_id" | "kind" | "occurred_at" | "reversed_at" | "seen_json", ProjectDataValue>
>;

export interface FileReportTables {
  sessions: ProjectDataRow[];
  knowledge: ProjectDataRow[];
  knowledge_audit: ProjectDataRow[];
  knowledge_feedback: ProjectDataRow[];
}

/** The counted reports of one Knowledge taken together. */
export interface ReportTotals {
  confirmed: number;
  contradicted: number;
  lastContradictedAt: string | null;
}

interface Fact {
  id: string;
  session: string | null;
  kind: string;
  at: string;
}

/** `YYYY-MM-DDTHH:mm:ss.SSSZ` */
const STORED_TIME_LENGTH = 24;
const REPORT_COLUMNS = PROJECT_DATA_EXPORT_COLUMNS.knowledge_feedback;

/** The other kind of the same Session is valid too. Its Session is the same, so only the withdrawal is asked. */
function CONFLICTED_FEEDBACK_SQL(alias: string): string {
  return `${alias}.session_id IS NOT NULL AND EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_session", "opposite")}
    WHERE opposite.knowledge_id = ${alias}.knowledge_id AND opposite.session_id = ${alias}.session_id
      AND opposite.kind <> ${alias}.kind AND opposite.reversed_at IS NULL)`;
}

/** A report that is counted: valid and not one half of a conflict. */
export function COUNTED_FEEDBACK_SQL(alias: string): string {
  return `${LIVE_FEEDBACK_SQL(alias)} AND NOT (${CONFLICTED_FEEDBACK_SQL(alias)})`;
}

/**
 * time(f) of a report not withdrawn, NULL when its Session is voided or gone: one search answers both. `completed_at`
 * is never NULL, and a report without a Session is a person's.
 */
function VALID_TIME_SQL(alias: string): string {
  return `CASE WHEN ${alias}.session_id IS NULL THEN ${alias}.occurred_at
    ELSE (SELECT finished.completed_at FROM ${throughIndex("sqlite_autoindex_sessions_1", "finished")}
      WHERE finished.id = ${alias}.session_id AND ${SESSION_STANDS_SQL("finished")}) END`;
}

/** time(f) of a counted report, NULL for any other: a report whose Session is voided or gone has no valid time. */
export function COUNTED_TIME_SQL(alias: string): string {
  return `CASE WHEN ${alias}.reversed_at IS NULL AND NOT (${CONFLICTED_FEEDBACK_SQL(alias)}) THEN ${VALID_TIME_SQL(alias)} END`;
}

/**
 * `ReportTotals` of the Knowledge whose id is `knowledgeId`, over its reports that `which` keeps (alias `report`), as one
 * JSON array for `parseReportTotals`: one range of the feedback index, with no grouping.
 */
export function REPORT_TOTALS_SQL(knowledgeId: string, which = "TRUE"): string {
  return `(SELECT json_array(COUNT(*) FILTER (WHERE report.kind <> 'contradicted'),
              COUNT(*) FILTER (WHERE report.kind = 'contradicted'),
              MAX(${VALID_TIME_SQL("report")}) FILTER (WHERE report.kind = 'contradicted'))
     FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "report")}
     WHERE report.knowledge_id = ${knowledgeId} AND ${which} AND ${COUNTED_FEEDBACK_SQL("report")})`;
}

export function parseReportTotals(json: string): ReportTotals {
  const [confirmed, contradicted, lastContradictedAt] = JSON.parse(json) as [number, number, string | null];
  return { confirmed, contradicted, lastContradictedAt };
}

/** The reports of the Knowledge row `knowledge` not withdrawn, under `alias`. Ends in a WHERE clause. */
function reportsOf(knowledge: string, alias: string): string {
  return `${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", alias)}
    WHERE ${alias}.knowledge_id = ${knowledge}.id AND ${alias}.reversed_at IS NULL`;
}

/** `alias` is a contradiction of `knowledge` not withdrawn: idx_knowledge_feedback_against holds nothing else. */
function againstSql(knowledge: string, alias: string): string {
  return `${alias}.knowledge_id = ${knowledge}.id AND ${alias}.kind = 'contradicted' AND ${alias}.reversed_at IS NULL`;
}

/** The latest counted confirmation of `knowledge` from before `seen_json`, a Session's or a person's. */
function latestUnmarkedSql(knowledge: string): string {
  return `(SELECT MAX(${VALID_TIME_SQL("used")}) FROM ${reportsOf(knowledge, "used")}
    AND used.seen_json IS NULL AND used.kind <> 'contradicted' AND NOT (${CONFLICTED_FEEDBACK_SQL("used")}))`;
}

/** One value as a source of one row: SQLite runs a subquery that names the outer row again for every row it filters. */
function onceAs(value: string, alias: string): string {
  return `json_each(json_array(${value})) AS ${alias}`;
}

/** No person saw `standing`, searched from the newest confirmation. */
function unseenSql(knowledge: string): string {
  return `(SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_person", "person")}
    CROSS JOIN json_each(${storedEntriesSql("person.seen_json", CELLS.knowledge_feedback.seen_json)}) AS looked
    WHERE person.knowledge_id = ${knowledge}.id AND person.session_id IS NULL AND person.reversed_at IS NULL
      AND looked.value = standing.session_id
    ORDER BY person.occurred_at DESC LIMIT 1) IS NULL`;
}

/**
 * The contradictions of `knowledge` that stand, under `standing`: later than its latest unmarked confirmation and seen by
 * no person. n reports, d contradictions after that confirmation, s names in all `seen`: O(n log n + d s).
 */
export function STANDING_CONTRADICTIONS_SQL(knowledge: string): string {
  return `FROM ${onceAs(latestUnmarkedSql(knowledge), "unmarked")}
    CROSS JOIN ${throughIndex("idx_knowledge_feedback_against", "standing")}
    WHERE ${againstSql(knowledge, "standing")}
      AND ${VALID_TIME_SQL("standing")} > COALESCE(unmarked.value, '') AND ${unseenSql(knowledge)}`;
}

/** A record nothing contradicts is not in doubt, so its reports are not walked. */
function ifContradicted(knowledge: string, answer: string, otherwise: string): string {
  return `CASE WHEN EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_against", "any_against")}
    WHERE ${againstSql(knowledge, "any_against")}) THEN ${answer} ELSE ${otherwise} END`;
}

/** The time of the latest contradiction that stands, NULL with none. */
function latestContradictionSql(knowledge: string): string {
  return `(SELECT MAX(${VALID_TIME_SQL("standing")}) ${STANDING_CONTRADICTIONS_SQL(knowledge)})`;
}

/** Nothing but its source supports the active `knowledge`: no convention and no counted confirmation. */
function leansOnSourceSql(knowledge: string): string {
  return `${knowledge}.status = 'active' AND NOT (${CONVENTION_MARK_SQL(`${knowledge}.`)})
    AND NOT EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "support")}
      WHERE support.knowledge_id = ${knowledge}.id AND support.kind <> 'contradicted' AND ${COUNTED_FEEDBACK_SQL("support")})`;
}

/** `answer` of the voided Session (`source`) that alone supported `knowledge`, else NULL. */
function ifUnsupported(knowledge: string, answer: string): string {
  return `(SELECT ${answer} FROM ${sourceOf(knowledge)} AND NOT ${SESSION_STANDS_SQL("source")} AND ${leansOnSourceSql(knowledge)})`;
}

/** The Session `knowledge` came from, under `source`. Ends in a WHERE clause. */
function sourceOf(knowledge: string): string {
  return `${throughIndex("sqlite_autoindex_sessions_1", "source")} WHERE source.id = ${knowledge}.session_id`;
}

/** `review.at` alone: not NULL <=> in doubt. */
export function DOUBTED_AT_SQL(knowledge: string): string {
  return `COALESCE(${ifContradicted(knowledge, latestContradictionSql(knowledge), "NULL")},
    ${ifUnsupported(knowledge, "source.voided_at")})`;
}

/** The Sessions of the contradictions that stand, as their index orders them, NULL with one: a merge patch then leaves the key out. */
function standingSessionsSql(knowledge: string): string {
  return `(SELECT IIF(COUNT(*) > 1, json_group_array(standing.session_id), NULL) ${STANDING_CONTRADICTIONS_SQL(knowledge)})`;
}

/** The latest contradiction that stands, the least Session id at one time: its time first, then who, and no sort. */
function contradictionReviewSql(knowledge: string): string {
  return ifContradicted(
    knowledge,
    `(SELECT json_patch(
        json_object('reason', 'contradicted', 'sessionId', MIN(standing.session_id), 'at', newest.value),
        json_object('sessionIds', json(${standingSessionsSql(knowledge)})))
      FROM ${onceAs(latestContradictionSql(knowledge), "newest")}
      CROSS JOIN ${throughIndex("idx_knowledge_feedback_against", "standing")}
      WHERE ${againstSql(knowledge, "standing")}
        AND ${VALID_TIME_SQL("standing")} = newest.value AND ${unseenSql(knowledge)}
      HAVING COUNT(*) > 0)`,
    "NULL",
  );
}

/**
 * The latest counted confirmation as one text, so one pass finds it: its time, then "~" for a person or a space and the
 * Session. A stored time is 24 characters (the instant triggers refuse any other), so the greatest text is the latest
 * one; at one time a person comes first, then the greatest Session id, the same on every computer.
 */
function lastConfirmationSql(knowledge: string): string {
  return `(SELECT MAX((${VALID_TIME_SQL("last")}) || COALESCE(' ' || last.session_id, '~'))
    FROM ${reportsOf(knowledge, "last")} AND last.kind <> 'contradicted' AND NOT (${CONFLICTED_FEEDBACK_SQL("last")}))`;
}

let columnsHoldAnswers = false;

/** Before migration 81 the columns are the answers and there is no `seen_json`: what a migration reads meanwhile. */
export function readingStoredAnswers<T>(work: () => T): T {
  const before = columnsHoldAnswers;
  columnsHoldAnswers = true;
  try {
    return work();
  } finally {
    columnsHoldAnswers = before;
  }
}

/** The select list of the answers of the Knowledge row `knowledge`; `lastConfirmationOf` reads the first. */
export function KNOWLEDGE_ANSWERS_SQL(knowledge: string): string {
  if (columnsHoldAnswers) return DERIVED_KNOWLEDGE_COLUMNS.map((column) => `${knowledge}.${column}`).join(", ");
  return `${LAST_CONFIRMATION_SQL(knowledge)}, ${KNOWLEDGE_DOUBT_SQL(knowledge)}`;
}

/** The rule `knowledge` replaced, as JSON, while that rule stays archived: NULL once it is active again or gone. */
export function REPLACED_SQL(knowledge: string): string {
  return `(SELECT json_object('id', replaced.id, 'title', replaced.title)
    FROM ${throughIndex("sqlite_autoindex_knowledge_1", "replaced")}
    WHERE replaced.id = ${knowledge}.supersedes_id AND replaced.project_id = ${knowledge}.project_id
      AND replaced.status = 'archived')`;
}

/**
 * What a contradiction and the source say of `knowledge`, for `KnowledgeDoubtRow`: every list and read of Knowledge
 * selects these. One seek of the source answers both its state and the review it causes.
 */
export function KNOWLEDGE_DOUBT_SQL(knowledge: string): string {
  return `${contradictionReviewSql(knowledge)} AS review_json,
    (SELECT json_object('state', ${SOURCE_STATE_SQL("source")},
        'unsupported', IIF(NOT ${SESSION_STANDS_SQL("source")} AND ${leansOnSourceSql(knowledge)}, 1, 0),
        'sessionId', source.id, 'at', source.voided_at,
        'replaced', IIF(${SESSION_STANDS_SQL("source")}, NULL, json(${REPLACED_SQL(knowledge)})))
      FROM ${sourceOf(knowledge)} AND ${SOURCE_STATE_SQL("source")} IS NOT NULL
    ) AS source_state`;
}

/** `SOURCE_STATE_SQL` writes the text in the same statement, so it always parses. */
const sourceStateOf = (row: KnowledgeDoubtRow): StoredSourceState | undefined =>
  row.source_state ? (JSON.parse(row.source_state) as StoredSourceState) : undefined;

function sourceReviewOf(source: StoredSourceState | undefined): KnowledgeReview | undefined {
  if (source?.unsupported !== 1) return undefined;
  return { reason: "source_voided", sessionId: source.sessionId, at: source.at };
}

/**
 * The review with every Session it names, for a fingerprint: the rule an item replaced is told with its review and is no
 * part of what a verdict stands on. A contradiction goes before the source.
 */
export function reviewJsonOf(row: KnowledgeDoubtRow): string | null {
  if (row.review_json) return row.review_json;
  const review = sourceReviewOf(sourceStateOf(row));
  return review ? JSON.stringify(review) : null;
}

/** The review and the state of the source as an answer gives them, with at most `KNOWLEDGE_REVIEW_SESSIONS_MAX` Sessions. */
export function knowledgeDoubtOf(row: KnowledgeDoubtRow): Unreadable<"review"> & {
  review?: KnowledgeReview;
  sourceState?: KnowledgeSourceState;
} {
  const source = sourceStateOf(row);
  const { values, marks } = readFields("knowledge", row, ["review"]);
  const review = (values.review as KnowledgeReview | undefined) ?? sourceReviewOf(source);
  if (review?.reason === "source_voided" && source?.replaced) review.replaced = source.replaced;
  if (review?.sessionIds) review.sessionIds = review.sessionIds.slice(0, KNOWLEDGE_REVIEW_SESSIONS_MAX);
  return { ...(review ? { review } : {}), ...(source ? { sourceState: source.state } : {}), ...marks };
}

export function LAST_CONFIRMATION_SQL(knowledge: string): string {
  return `${lastConfirmationSql(knowledge)} AS last_confirmation`;
}

export function lastConfirmationOf(row: KnowledgeAnswerRow): { at: string | null; sessionId: string | null } {
  if (row.last_confirmation === undefined)
    return { at: row.last_confirmed_at ?? null, sessionId: row.last_confirmed_session_id ?? null };
  if (row.last_confirmation === null) return { at: null, sessionId: null };
  const bySession = row.last_confirmation[STORED_TIME_LENGTH] === " ";
  return {
    at: row.last_confirmation.slice(0, STORED_TIME_LENGTH),
    sessionId: bySession ? row.last_confirmation.slice(STORED_TIME_LENGTH + 1) : null,
  };
}

export function CONTRADICTED_SQL(knowledge: string): string {
  return `(${ifContradicted(knowledge, `EXISTS (SELECT 1 ${STANDING_CONTRADICTIONS_SQL(knowledge)})`, "0")})`;
}

export function IN_DOUBT_SQL(knowledge: string): string {
  return `(${CONTRADICTED_SQL(knowledge)} OR ${ifUnsupported(knowledge, "1")} IS NOT NULL)`;
}

/** What a report saw; absent in one from before `seen_json`. */
const seenIn = (text: ProjectDataValue | undefined) =>
  decode(CELLS.knowledge_feedback.seen_json, typeof text === "string" ? text : null);

/**
 * `IN_DOUBT_SQL` of a convention, for reports and Sessions in memory: what an import will leave. Its mark supports it, so
 * only a contradiction puts it in doubt. A test holds the two together.
 */
export function standsInDoubt(
  reports: readonly ReportRow[],
  sessionOf: (sessionId: string) => ReportSession | undefined,
): boolean {
  const valid = reports.flatMap((row) => {
    const session = row.session_id ? sessionOf(String(row.session_id)) : undefined;
    if (row.reversed_at || (row.session_id && !sessionStands(session))) return [];
    return [{ row, at: String(session?.completed_at ?? row.occurred_at) }];
  });
  const kinds = new Map<string, Set<string>>();
  for (const { row } of valid) {
    if (!row.session_id) continue;
    const said = kinds.get(String(row.session_id));
    if (said) said.add(String(row.kind));
    else kinds.set(String(row.session_id), new Set([String(row.kind)]));
  }
  const seen = new Set<string>();
  let latestUnmarked = "";
  for (const { row, at } of valid) {
    const saw = seenIn(row.seen_json);
    if (saw.kind === "value") {
      if (!row.session_id) for (const id of saw.value) seen.add(id);
      continue;
    }
    // One nobody can read proves of no contradiction that a person saw it.
    const isUnmarked =
      saw.kind === "absent" &&
      (!row.session_id || (row.kind === "applied" && kinds.get(String(row.session_id))!.size === 1));
    if (isUnmarked && at > latestUnmarked) latestUnmarked = at;
  }
  return valid.some(
    ({ row, at }) => row.kind === "contradicted" && !seen.has(String(row.session_id)) && at > latestUnmarked,
  );
}

/** Those of `knowledgeIds` that are in doubt and carry a convention mark, or lost one. */
export function conventionsInDoubt(db: DatabaseSync, knowledgeIds: readonly string[]): string[] {
  if (knowledgeIds.length === 0) return [];
  return (
    db
      .prepare(
        `SELECT k.id FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         WHERE (k.convention_confirmed_at <> '' OR k.convention_withdrawal_json <> '') AND ${IN_DOUBT_SQL("k")}`,
      )
      .all(idListJson(knowledgeIds)) as Array<{ id: string }>
  ).map(({ id }) => id);
}

/**
 * Whether the mark of a convention was taken away by a doubt, or by what nobody can read, and is not set again. One that
 * never was a convention lost nothing.
 */
export const CONVENTION_LOST_SQL = (knowledge: string) =>
  `(COALESCE(${knowledge}.convention_confirmed_at, '') = ''
    AND ${storedCaseSql(`${knowledge}.convention_withdrawal_json`, CELLS.knowledge.convention_withdrawal_json, {
      value: `json_extract(${knowledge}.convention_withdrawal_json, '$.reason') = 'needs_review'`,
      absent: "0",
      unreadable: "1",
    })})`;

/** The Knowledge that the Session contradicts, whose convention mark a doubt took away: voiding brings none back. */
export function lostConventionsOf(db: DatabaseSync, sessionId: string): string[] {
  return (
    db
      .prepare(
        `SELECT k.id FROM ${throughIndex("idx_knowledge_feedback_session_occurred", "f")}
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = f.knowledge_id
         WHERE f.session_id = ? AND f.kind = 'contradicted' AND f.reversed_at IS NULL AND ${CONVENTION_LOST_SQL("k")}
         ORDER BY f.occurred_at, f.rowid`,
      )
      .all(sessionId) as Array<{ id: string }>
  ).map(({ id }) => id);
}

/* ------------------------------------------------------------------------------------------------------- writing */

/** Now, or the first free millisecond after it: a person's report is named by its time, so two never share one. */
export function personsReportTime(db: DatabaseSync, knowledgeId: string, now: string): string {
  const taken = db.prepare(
    `SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_person", "f")}
     WHERE f.knowledge_id = ? AND f.occurred_at = ? AND f.session_id IS NULL`,
  );
  let at = now;
  while (taken.get(knowledgeId, at)) at = new Date(Date.parse(at) + 1).toISOString();
  return at;
}

/**
 * A person's confirmation, or an Agent review's. It saw the contradictions valid now that the reader was `shown`, and
 * without `shown`, as from a caller that does not say, every one of them.
 */
export function insertPersonsReport(
  db: DatabaseSync,
  report: { id: string; knowledgeId: string; projectId: string; at: string },
  shown?: readonly string[],
): void {
  db.prepare(
    `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, seen_json)
     SELECT @id, @knowledgeId, @projectId, NULL, 'manual_confirm', @at, json_group_array(seen.session_id)
     FROM (SELECT f.session_id FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
           WHERE f.knowledge_id = @knowledgeId AND f.kind = 'contradicted' AND ${LIVE_FEEDBACK_SQL("f")}
             AND (@shown IS NULL OR f.session_id IN (SELECT value FROM json_each(@shown)))
           ORDER BY f.session_id) AS seen`,
  ).run({ ...report, shown: shown ? idListJson(shown) : null });
}

/**
 * One (Knowledge, Session, kind) is one row. The other kind from the same Session corrects it: the earlier row is
 * withdrawn and stays as history. A withdrawal never ends, so a Session cannot go back to what it corrected.
 * A use saw no contradiction, whatever its Agent read, so it settles none.
 */
export function recordSessionReport(
  db: DatabaseSync,
  report: {
    id: string;
    knowledgeId: string;
    projectId: string;
    sessionId: string;
    kind: "applied" | "contradicted";
    at: string;
    now: string;
  },
): SessionReportOutcome {
  const rows = prepared(
    db,
    `SELECT f.id, f.kind, f.reversed_at FROM ${throughIndex("idx_knowledge_feedback_session", "f")}
       WHERE f.knowledge_id = ? AND f.session_id = ?`,
  ).all(report.knowledgeId, report.sessionId) as Array<{ id: string; kind: string; reversed_at: string | null }>;
  const same = rows.find((row) => row.kind === report.kind);
  if (same?.reversed_at) return "used";
  const other = rows.find((row) => row.kind !== report.kind && row.reversed_at === null);
  if (other) db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(report.now, other.id);
  if (!same) {
    prepared(
      db,
      `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, seen_json)
       VALUES (@id, @knowledgeId, @projectId, @sessionId, @kind, @at, IIF(@kind = 'applied', '[]', NULL))`,
    ).run({
      id: report.id,
      knowledgeId: report.knowledgeId,
      projectId: report.projectId,
      sessionId: report.sessionId,
      kind: report.kind,
      at: report.at,
    });
  }
  return other ? "corrected" : same ? "repeated" : "recorded";
}

/** The Knowledge whose answers a Session's state is part of, each once: what it reported, and the active ones it is the source of. */
export function knowledgeOfSession(db: DatabaseSync, sessionId: string): string[] {
  // One statement, as every changed Session runs it under the write lock; most find nothing.
  const rows = prepared(
    db,
    `SELECT f.knowledge_id AS id FROM ${throughIndex("idx_knowledge_feedback_session_occurred", "f")} WHERE f.session_id = ?
     UNION ALL
     SELECT k.id FROM ${throughIndex("idx_knowledge_session_active", "k")} WHERE k.session_id = ? AND k.status = 'active'`,
  ).all(sessionId, sessionId) as Array<{ id: string }>;
  return [...new Set(rows.map(({ id }) => id))];
}

/** The Knowledge the listed Sessions have reported. */
export function reportedKnowledgeIds(db: DatabaseSync, sessionIds: readonly string[]): string[] {
  if (sessionIds.length === 0) return [];
  return (
    prepared(
      db,
      `SELECT DISTINCT f.knowledge_id AS id FROM json_each(?) ids
         CROSS JOIN ${throughIndex("idx_knowledge_feedback_session_occurred", "f")} ON f.session_id = ids.value`,
    ).all(JSON.stringify(sessionIds)) as Array<{ id: string }>
  ).map(({ id }) => id);
}

const SEEN = CELLS.knowledge_feedback.seen_json;
/** What a confirmation saw, where the text nobody could read had to go: still nothing anybody can read. */
const SAW_UNKNOWN = "{}";

/**
 * A permanently deleted Session leaves no mark behind in what a confirmation saw. A list that nobody can read and that
 * holds its id loses its text, and stays one nobody can read.
 */
export function forgetSeenSession(db: DatabaseSync, projectId: string, sessionId: string): void {
  db.prepare(
    `UPDATE knowledge_feedback SET seen_json = ${storedCaseSql("seen_json", SEEN, {
      value: "(SELECT json_group_array(value) FROM json_each(knowledge_feedback.seen_json) WHERE value <> @sessionId)",
      absent: "seen_json",
      unreadable: `'${SAW_UNKNOWN}'`,
    })}
     WHERE id IN (SELECT f.id FROM ${throughIndex("idx_knowledge_feedback_project_occurred_walk", "f")}
                  WHERE f.project_id = @projectId AND instr(f.seen_json, @sessionId) > 0
                    AND ${storedCaseSql("f.seen_json", SEEN, {
                      value: "EXISTS (SELECT 1 FROM json_each(f.seen_json) WHERE value = @sessionId)",
                      absent: "0",
                      unreadable: "1",
                    })})`,
  ).run({ projectId, sessionId });
}

/* ---------------------------------------------------------------------------------------------------- merging */

const earliest = (left: ProjectDataValue | undefined, right: ProjectDataValue | undefined): string | null => {
  const times = [left, right].filter((time): time is string => typeof time === "string").sort();
  return times[0] ?? null;
};

/** What either copy saw. Beside one nobody can read, the copy that can be read is what is known. */
const joinedSeen = (here: ProjectDataValue | undefined, file: ProjectDataValue | undefined): string | null => {
  const [ours, theirs] = [seenIn(here), seenIn(file)];
  if (ours.kind === "value" && theirs.kind === "value")
    return JSON.stringify([...new Set([...ours.value, ...theirs.value])].sort());
  const isTheirs = ours.kind !== "value" && (theirs.kind === "value" || ours.kind === "absent");
  const kept = isTheirs ? file : here;
  return typeof kept === "string" ? kept : null;
};

/** A Session's report is one per kind, a person's one per instant. */
const naturalKey = (row: ProjectDataRow): string =>
  JSON.stringify(row.session_id ? [row.knowledge_id, row.session_id, row.kind] : [row.knowledge_id, row.occurred_at]);

/**
 * Two copies of one report as one row, the `local` one's id kept: a semilattice join, so every order of merges ends
 * alike. Withdrawn on either is withdrawn, at the earlier time; the earlier time of the report; what either saw.
 */
export function joinReports(local: ProjectDataRow, imported: ProjectDataRow): ProjectDataRow {
  const own = Object.fromEntries(REPORT_COLUMNS.map((column) => [column, local[column] ?? null])) as ProjectDataRow;
  return {
    ...own,
    occurred_at: earliest(local.occurred_at, imported.occurred_at),
    reversed_at: earliest(local.reversed_at, imported.reversed_at),
    seen_json: joinedSeen(local.seen_json, imported.seen_json),
  };
}

export function sameReportRow(local: ProjectDataRow, imported: ProjectDataRow): boolean {
  return ["knowledge_id", "session_id", "kind"].every(
    (column) => (local[column] ?? null) === (imported[column] ?? null),
  );
}

/** The stored row that is the same report as an imported row under another id. */
export function storedSameReport(db: DatabaseSync, row: ProjectDataRow): ProjectDataRow | undefined {
  const columns = REPORT_COLUMNS.join(", ");
  const statement = row.session_id
    ? db.prepare(
        `SELECT ${columns} FROM ${throughIndex("idx_knowledge_feedback_session", "f")}
         WHERE f.knowledge_id = ? AND f.session_id = ? AND f.kind = ?`,
      )
    : db.prepare(
        `SELECT ${columns} FROM ${throughIndex("idx_knowledge_feedback_person", "f")}
         WHERE f.knowledge_id = ? AND f.occurred_at = ? AND f.session_id IS NULL`,
      );
  const keys = row.session_id ? [row.knowledge_id, row.session_id, row.kind] : [row.knowledge_id, row.occurred_at];
  return statement.get(...(keys as string[])) as ProjectDataRow | undefined;
}

/** A file does not bring back, in what a confirmation saw, a Session this computer deleted for good. */
export function dropDeletedSeen(db: DatabaseSync, reports: readonly ProjectDataRow[]): void {
  const deleted = db.prepare(
    `SELECT value FROM json_each(?) WHERE value IN (SELECT session_id FROM session_deletion_audit)
       AND value NOT IN (SELECT id FROM sessions)`,
  );
  const inText = db.prepare("SELECT 1 FROM session_deletion_audit WHERE instr(?, session_id) > 0 LIMIT 1");
  for (const row of reports) {
    const saw = seenIn(row.seen_json);
    if (saw.kind === "unreadable" && inText.get(saw.text)) row.seen_json = SAW_UNKNOWN;
    if (saw.kind !== "value") continue;
    const gone = new Set((deleted.all(String(row.seen_json)) as Array<{ value: string }>).map(({ value }) => value));
    if (gone.size === 0) continue;
    row.seen_json = JSON.stringify(saw.value.filter((id) => !gone.has(id)));
  }
}

/* ------------------------------------------------------------------------------- the one conversion of old data */

const instant = (text: ProjectDataValue | undefined): string | undefined => {
  const read = typeof text === "string" ? readInstant(text) : undefined;
  return read?.kind === "instant" ? read.value : undefined;
};

const storedText = (value: ProjectDataValue | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;

const textOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** What an audit row says was reported at its own time, compared as instants. */
function auditedFacts(row: ProjectDataRow): Fact[] {
  const at = instant(row.occurred_at);
  const after = withoutWord(decode(CELLS.knowledge_audit.after_json, storedText(row.after_json)), "again");
  const changed = typeof row.changed_fields_json === "string" ? row.changed_fields_json : "";
  if (at === undefined || !after) return [];
  const facts: Fact[] = [];
  if (changed.includes('"lastConfirmedAt"') && instant(textOf(after.lastConfirmedAt)) === at) {
    const session = textOf(after.lastConfirmedSessionId) ?? null;
    facts.push({ id: String(row.id), session, kind: session ? "applied" : "manual_confirm", at });
  }
  const review = after.review as { sessionId?: unknown; at?: unknown } | undefined;
  const reviewSession = textOf(review?.sessionId);
  if (changed.includes('"review"') && reviewSession && instant(textOf(review?.at)) === at) {
    facts.push({ id: String(row.id), session: reviewSession, kind: "contradicted", at });
  }
  return facts;
}

/** UUIDv8 of the fact's own words: no clock, machine or project, so two computers make the same row. */
function contentId(knowledge: ProjectDataValue | undefined, session: string | null, kind: string, at: string): string {
  const hex = createHash("sha256")
    .update(JSON.stringify(["knowledge-feedback-backfill/1", knowledge, session, kind, at]))
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** One row per natural key, in id order, and the ids merged away. */
function joinByNaturalKey(reports: readonly ProjectDataRow[]) {
  const kept = new Map<string, ProjectDataRow>();
  const dropped: string[] = [];
  for (const row of [...reports].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))) {
    const key = naturalKey(row);
    const first = kept.get(key);
    if (!first) kept.set(key, row);
    else {
      kept.set(key, joinReports(first, row));
      dropped.push(String(row.id));
    }
  }
  return { kept, dropped };
}

/** The reports the item's own columns speak of: its last confirmation and its open contradiction. */
function reportsOfColumns(item: ProjectDataRow) {
  const doubt = item.review_json
    ? (withoutWord(decode(CELLS.knowledge.review_json, storedText(item.review_json)), "again") ?? {})
    : undefined;
  const confirmedBy = textOf(item.last_confirmed_session_id) ?? null;
  return [
    ...(item.last_confirmed_at
      ? [{ session: confirmedBy, kind: confirmedBy ? "applied" : "manual_confirm", said: item.last_confirmed_at }]
      : []),
    ...(doubt
      ? [{ session: textOf(doubt.sessionId) ?? null, kind: "contradicted", said: textOf(doubt.at) ?? null }]
      : []),
  ];
}

/**
 * The conversion of one Knowledge item's stored state into reports, for the upgrade and for a file alike. `reports`
 * are its report rows, `audits` its audit rows, `completed` the completion of a Session of its project (undefined when
 * there is none). Answers the rows to keep (one per natural key), the ids merged away and the rows added. A fact no row
 * can hold (its Session is gone, or its time cannot be read) is dropped with the column that held it.
 */
function convertReports(
  item: ProjectDataRow,
  reports: readonly ProjectDataRow[],
  audits: () => readonly ProjectDataRow[],
  completed: (sessionId: string) => ProjectDataValue | undefined,
): { rows: ProjectDataRow[]; dropped: string[]; added: ProjectDataRow[] } {
  const { kept, dropped } = joinByNaturalKey(reports);
  const added: ProjectDataRow[] = [];
  const wanted = reportsOfColumns(item);
  if (wanted.length === 0) return { rows: [...kept.values()], dropped, added };
  const facts = audits().flatMap(auditedFacts);
  const usedIds = new Set(reports.map((row) => String(row.id)));
  for (const { session, kind, said } of wanted) {
    // A Session's report happened when the Session completed, so an unreadable time of one is still known.
    const at = instant(said) ?? (session ? instant(completed(session)) : undefined);
    if (at === undefined) continue;
    const row = { knowledge_id: item.id!, project_id: item.project_id!, session_id: session, kind, occurred_at: at };
    if (kept.has(naturalKey(row))) continue;
    if (kind !== "manual_confirm" && !(session && completed(session) !== undefined)) continue;
    // Until 1.8 a permanent deletion cleared the Session and left its time, which then reads as a person's.
    const sameTime = facts.filter((fact) => fact.at === at && fact.kind !== "contradicted");
    if (kind === "manual_confirm" && sameTime.length > 0 && sameTime.every((fact) => fact.session !== null)) continue;
    const id =
      facts
        .filter((fact) => fact.at === at && fact.kind === kind && fact.session === session && !usedIds.has(fact.id))
        .map((fact) => fact.id)
        .sort()[0] ?? contentId(item.id, session, kind, at);
    usedIds.add(id);
    const full: ProjectDataRow = { id, ...row, reversed_at: null, seen_json: null };
    kept.set(naturalKey(row), full);
    added.push(full);
  }
  return { rows: [...kept.values()], dropped, added };
}

/** Migration 81: every item's reports and columns become report rows, one item in memory at a time. */
export function convertStoredReports(db: DatabaseSync): void {
  const items = db
    .prepare(
      `SELECT id, project_id, last_confirmed_at, last_confirmed_session_id, review_json FROM knowledge
       WHERE last_confirmed_at IS NOT NULL OR review_json IS NOT NULL
         OR id IN (SELECT knowledge_id FROM knowledge_feedback) ORDER BY id`,
    )
    .all() as ProjectDataRow[];
  const reportsOfItem = db.prepare(
    `SELECT ${REPORT_COLUMNS.join(", ")} FROM knowledge_feedback WHERE knowledge_id = ?`,
  );
  const auditsOfItem = db.prepare(
    "SELECT id, occurred_at, after_json, changed_fields_json FROM knowledge_audit WHERE knowledge_id = ?",
  );
  const session = db.prepare("SELECT completed_at FROM sessions WHERE id = ? AND project_id = ?");
  const drop = db.prepare("DELETE FROM knowledge_feedback WHERE id = ?");
  const join = db.prepare("UPDATE knowledge_feedback SET occurred_at = ?, reversed_at = ? WHERE id = ?");
  const insert = db.prepare(
    `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const item of items) {
    const stored = reportsOfItem.all(item.id as string) as ProjectDataRow[];
    const result = convertReports(
      item,
      stored,
      () => auditsOfItem.all(item.id as string) as ProjectDataRow[],
      (id) => (session.get(id, item.project_id as string) as ProjectDataRow | undefined)?.completed_at,
    );
    for (const id of result.dropped) drop.run(id);
    const added = new Set(result.added);
    for (const row of result.rows) {
      if (added.has(row)) {
        insert.run(
          row.id as string,
          row.knowledge_id as string,
          row.project_id as string,
          row.session_id as string | null,
          row.kind as string,
          row.occurred_at as string,
        );
      } else if (result.dropped.length > 0) {
        join.run(row.occurred_at as string, row.reversed_at as string | null, row.id as string);
      }
    }
  }
}

/**
 * The same conversion over a file's rows, judged by the file's own Sessions, before anything is planned from them.
 * A streamed file keeps the heavy columns out of its rows, so each row the conversion reads is filled in by `hydrate`.
 */
export function convertFileReports(tables: FileReportTables, hydrate: (row: ProjectDataRow) => ProjectDataRow): void {
  const byItem = (rows: readonly ProjectDataRow[]) => {
    const grouped = new Map<string, ProjectDataRow[]>();
    for (const row of rows) {
      const list = grouped.get(String(row.knowledge_id));
      if (list) list.push(row);
      else grouped.set(String(row.knowledge_id), [row]);
    }
    return grouped;
  };
  const reports = byItem(tables.knowledge_feedback);
  const audits = byItem(tables.knowledge_audit);
  const sessions = new Map(tables.sessions.map((row) => [String(row.id), row]));
  const converted: ProjectDataRow[] = [];
  tables.knowledge = tables.knowledge.map((slim) => {
    const item = hydrate(slim);
    const speaks = DERIVED_KNOWLEDGE_COLUMNS.some((column) => Boolean(item[column]));
    const own = (reports.get(String(item.id)) ?? []).map(hydrate);
    reports.delete(String(item.id));
    converted.push(
      ...convertReports(
        item,
        own,
        () => (audits.get(String(item.id)) ?? []).map(hydrate),
        (id) => {
          const session = sessions.get(id);
          return session && session.project_id === item.project_id ? session.completed_at : undefined;
        },
      ).rows,
    );
    return speaks ? { ...slim, last_confirmed_at: null, last_confirmed_session_id: null, review_json: null } : slim;
  });
  // Reports of an item the file does not carry stay for the planner to refuse.
  tables.knowledge_feedback = [...converted, ...[...reports.values()].flat()];
}
