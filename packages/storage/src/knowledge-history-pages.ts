import type { DatabaseSync } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type CountedPage,
  type KnowledgeAuditRecord,
  type KnowledgeChange,
  type KnowledgeFeedbackKind,
  type KnowledgeFeedbackRecord,
  type KnowledgeRecord,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { COUNTED_TIME_SQL, parseReportTotals, REPORT_TOTALS_SQL, type ReportTotals } from "./knowledge-feedback.js";
import { firstPageTotal, keysetScope, runKeyset, type KeysetScope, type KeysetSpec } from "./query/keyset.js";
import { SESSION_TITLE_SQL } from "./query/single-candidate.js";
import { toKnowledgeAudit, type KnowledgeAuditRow } from "./session-record-codecs.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { storedCaseSql, storedEntriesSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";
import { joinMarks, readFields } from "./stored-fields.js";

const HISTORY_PAGE_DEFAULT = 100;
const HISTORY_PAGE_MAX = 200;

type AuditKeyRow = { occurred_at: string; sequence: number; walk_seq: number };

interface FeedbackRow {
  id: string;
  kind: KnowledgeFeedbackKind;
  session_id: string | null;
  session_title: string | null;
  occurred_at: string;
  reversed_at: string | null;
  walk_seq: number;
}

/** `counted_at`: the time a counted report counts at, NULL for one that does not count. */
type CountedFeedbackRow = FeedbackRow & { counted_at: string | null };

/**
 * Audit rows of one Knowledge, newest first: a display list by the exported time and `sequence` (the steps of one
 * millisecond; 0 for a row from a format-1 import), with `walk_seq` breaking what is left.
 */
const KNOWLEDGE_AUDIT_BY_OCCURRED: KeysetSpec<AuditKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.auditHistory,
  class: "display",
  columns: [
    { sql: "a.occurred_at", direction: "desc", kind: "timestamp", read: (row) => row.occurred_at },
    { sql: "a.sequence", direction: "desc", kind: "integer", read: (row) => row.sequence },
    { sql: "a.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: HISTORY_PAGE_DEFAULT,
  maxLimit: HISTORY_PAGE_MAX,
};

/**
 * Every confirmation and contradiction of one Knowledge, newest first, a withdrawn one included with its `reversedAt`:
 * the list is the history, while the counts read only the rows that still stand. No row is filtered, so a page reads
 * `limit + 1` rows however many are withdrawn.
 */
const KNOWLEDGE_FEEDBACK_BY_OCCURRED: KeysetSpec<FeedbackRow> = {
  ...KEYSET_CURSOR_SHAPES.feedbackHistory,
  class: "display",
  columns: [
    { sql: "f.occurred_at", direction: "desc", kind: "timestamp", read: (row) => row.occurred_at },
    { sql: "f.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: HISTORY_PAGE_DEFAULT,
  maxLimit: HISTORY_PAGE_MAX,
};

export interface HistoryPageRequest {
  cursor?: string;
  limit?: number;
}

type InvalidCursor = { outcome: "invalid_cursor"; reason: string };

export type HistoryPage<Item> = CountedPage<Item> | InvalidCursor;

/**
 * One page of a Knowledge's audit rows, newest first, with the columns the reader asks for beside the key. The first
 * page and the number of all its rows are of one read transaction.
 */
function auditPage<Row extends AuditKeyRow, Item>(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
  scope: KeysetScope,
  columns: string,
  toItem: (row: Row) => Item,
): HistoryPage<Item> {
  const from = `FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
            WHERE a.knowledge_id = ? AND a.project_id = ?`;
  return runReadTransaction(db, () => {
    const page = runKeyset<Row>(
      db,
      KNOWLEDGE_AUDIT_BY_OCCURRED,
      { ...request, filter: { knowledgeId, projectId } },
      (plan) => ({
        sql: `SELECT ${columns}, a.occurred_at, a.sequence, a.walk_seq
            ${from} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [knowledgeId, projectId, ...plan.whereParameters],
      }),
      scope,
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const total = firstPageTotal(request.cursor, page, () => {
      const counted = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(knowledgeId, projectId);
      return (counted as { total: number }).total;
    });
    return { items: page.items.map(toItem), completeness: page.completeness, ...total };
  });
}

export function readAuditPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
  scope: KeysetScope = keysetScope(db),
): HistoryPage<KnowledgeAuditRecord> {
  return auditPage<KnowledgeAuditRow & AuditKeyRow, KnowledgeAuditRecord>(
    db,
    knowledgeId,
    projectId,
    request,
    scope,
    "a.id, a.knowledge_id, a.project_id, a.action, a.before_json, a.after_json, a.changed_fields_json",
    toKnowledgeAudit,
  );
}

const CHANGED_FIELDS_SQL = storedEntriesSql("a.changed_fields_json", CELLS.knowledge_audit.changed_fields_json);

/**
 * `snapshot`'s values of the row's changed fields, taken in SQL so that the fields left as they were stay there. `->`
 * gives each value's own JSON text. A field name is compared with the snapshot's keys and never written as a JSON path:
 * an imported one may be any text.
 */
function changedValuesSql(snapshot: "a.before_json" | "a.after_json"): string {
  return `(SELECT json_group_object(part.key, ${snapshot} -> part.fullkey)
           FROM json_each(${snapshot}) AS part WHERE part.key IN (SELECT value FROM json_each(${CHANGED_FIELDS_SQL})))`;
}

const AUDIT = CELLS.knowledge_audit;
const BEFORE_SQL = storedCaseSql("a.before_json", AUDIT.before_json, {
  value: changedValuesSql("a.before_json"),
  absent: "NULL",
  unreadable: "NULL",
});
const BEFORE_UNREADABLE_SQL = storedCaseSql("a.before_json", AUDIT.before_json, {
  value: "0",
  absent: "0",
  unreadable: "1",
});
/** A change always has what it wrote: without it, the item says that nobody can read it. */
const AFTER_SQL = storedCaseSql("a.after_json", AUDIT.after_json, {
  value: `CASE WHEN a.action = 'created' THEN a.after_json ELSE ${changedValuesSql("a.after_json")} END`,
  absent: "NULL",
  unreadable: "NULL",
});

interface ChangeRow extends AuditKeyRow {
  id: string;
  action: KnowledgeChange["action"];
  changed_fields_json: string;
  before_values: string | null;
  before_unreadable: 0 | 1;
  /** None when the snapshot does not read as a record. */
  after_values: string | null;
}

function toKnowledgeChange(row: ChangeRow): KnowledgeChange {
  const { values: read, marks } = readFields("knowledge_audit", row, ["changedFields"]);
  const changedFields = read.changedFields ?? [];
  const change = { id: row.id, action: row.action, occurredAt: row.occurred_at, changedFields };
  if (row.after_values === null) return { ...change, unreadable: true };
  const values = (stored: string): Partial<KnowledgeRecord> => {
    const snapshot = JSON.parse(stored) as Partial<KnowledgeRecord>;
    // An older snapshot carries no appliesTo; the history reads it as empty (`withKnowledgeDefaults`).
    return changedFields.includes("appliesTo") || row.action === "created" ? { appliesTo: [], ...snapshot } : snapshot;
  };
  return {
    ...change,
    ...(row.before_values === null ? {} : { before: values(row.before_values) }),
    after: values(row.after_values),
    ...joinMarks(row.before_unreadable ? { unreadable: ["before"] } : {}, marks),
  };
}

export function readChangesPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
): HistoryPage<KnowledgeChange> {
  return auditPage<ChangeRow, KnowledgeChange>(
    db,
    knowledgeId,
    projectId,
    request,
    keysetScope(db),
    `a.id, a.action, a.changed_fields_json,
     CASE WHEN a.action <> 'created' THEN ${BEFORE_SQL} END AS before_values, ${BEFORE_UNREADABLE_SQL} AS before_unreadable,
     ${AFTER_SQL} AS after_values`,
    toKnowledgeChange,
  );
}

const FEEDBACK_ROWS_SQL = `FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
            WHERE f.knowledge_id = ?`;

/** One page of a Knowledge's reports, newest first, with the columns the reader asks for beside the item's own. */
function feedbackRows<Row extends FeedbackRow>(
  db: DatabaseSync,
  knowledgeId: string,
  request: HistoryPageRequest,
  scope: KeysetScope,
  columns = "",
) {
  return runKeyset<Row>(
    db,
    KNOWLEDGE_FEEDBACK_BY_OCCURRED,
    { ...request, filter: { knowledgeId } },
    (plan) => ({
      sql: `SELECT f.id, f.kind, f.session_id, ${SESSION_TITLE_SQL("f")} AS session_title, f.occurred_at,
                   f.reversed_at, f.walk_seq${columns}
            ${FEEDBACK_ROWS_SQL} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [knowledgeId, ...plan.whereParameters],
    }),
    scope,
  );
}

function toKnowledgeFeedback(row: FeedbackRow): KnowledgeFeedbackRecord {
  return {
    id: row.id,
    kind: row.kind,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
    occurredAt: row.occurred_at,
    ...(row.reversed_at ? { reversedAt: row.reversed_at } : {}),
  };
}

function readFeedbackPage(
  db: DatabaseSync,
  knowledgeId: string,
  request: HistoryPageRequest,
  scope: KeysetScope,
): HistoryPage<KnowledgeFeedbackRecord> {
  const page = feedbackRows(db, knowledgeId, request, scope);
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return { items: page.items.map(toKnowledgeFeedback), completeness: page.completeness };
}

const NO_REPORTS: ReportTotals = { confirmed: 0, contradicted: 0, lastContradictedAt: null };

function sumOfTotals(left: ReportTotals, right: ReportTotals): ReportTotals {
  const latest = [left.lastContradictedAt ?? "", right.lastContradictedAt ?? ""].sort()[1]!;
  return {
    confirmed: left.confirmed + right.confirmed,
    contradicted: left.contradicted + right.contradicted,
    lastContradictedAt: latest || null,
  };
}

function totalsOfRow({ kind, counted_at: at }: CountedFeedbackRow): ReportTotals {
  if (at === null) return NO_REPORTS;
  return kind === "contradicted"
    ? { confirmed: 0, contradicted: 1, lastContradictedAt: at }
    : { confirmed: 1, contradicted: 0, lastContradictedAt: null };
}

/**
 * The totals of the reports after `last` in the list, as two ranges of the index: SQLite tests one comparison of both
 * key columns again on every row.
 */
function totalsAfter(db: DatabaseSync, knowledgeId: string, last: FeedbackRow): ReportTotals {
  const { older, tied } = db
    .prepare(
      `SELECT ${REPORT_TOTALS_SQL("@knowledgeId", "report.occurred_at < @at")} AS older,
              ${REPORT_TOTALS_SQL("@knowledgeId", "report.occurred_at = @at AND report.walk_seq < @seq")} AS tied`,
    )
    .get({ knowledgeId, at: last.occurred_at, seq: last.walk_seq }) as { older: string; tied: string };
  return sumOfTotals(parseReportTotals(older), parseReportTotals(tied));
}

/**
 * The first page of a Knowledge's reports and the totals of all of them, from one walk of the list: the page's rows are
 * counted as they are read, and the rows after them, if any, in SQL from where the page ended. The page's own `total` is
 * every report listed, withdrawn ones too. All of it is of one read transaction.
 */
export function readFeedbackWithTotals(
  db: DatabaseSync,
  knowledgeId: string,
  request: Pick<HistoryPageRequest, "limit">,
  scope: KeysetScope,
): { page: CountedPage<KnowledgeFeedbackRecord>; totals: ReportTotals } | InvalidCursor {
  return runReadTransaction(db, () => {
    const page = feedbackRows<CountedFeedbackRow>(
      db,
      knowledgeId,
      request,
      scope,
      `, ${COUNTED_TIME_SQL("f")} AS counted_at`,
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const { items, completeness } = page;
    const after = completeness.state === "complete" ? NO_REPORTS : totalsAfter(db, knowledgeId, items.at(-1)!);
    const total = firstPageTotal(undefined, page, () => {
      const counted = db.prepare(`SELECT COUNT(*) AS total ${FEEDBACK_ROWS_SQL}`).get(knowledgeId);
      return (counted as { total: number }).total;
    });
    return {
      page: { items: items.map(toKnowledgeFeedback), completeness, ...total },
      totals: items.map(totalsOfRow).reduce(sumOfTotals, after),
    };
  });
}

export type HistoryCursorPage =
  | { list: "history"; items: KnowledgeAuditRecord[]; completeness: Completeness }
  | { list: "feedback"; items: KnowledgeFeedbackRecord[]; completeness: Completeness }
  | InvalidCursor;

/** A cursor is bound to the list it came from; the audit list is tried first, then the feedback list. */
export function readHistoryCursorPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest & { cursor: string },
  scope: KeysetScope = keysetScope(db),
): HistoryCursorPage {
  const audit = readAuditPage(db, knowledgeId, projectId, request, scope);
  if (!("outcome" in audit)) return { list: "history", ...audit };
  if (audit.reason !== "other_query") return audit;
  const feedback = readFeedbackPage(db, knowledgeId, request, scope);
  return "outcome" in feedback ? feedback : { list: "feedback", ...feedback };
}
