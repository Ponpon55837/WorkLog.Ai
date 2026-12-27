import type { DatabaseSync } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type KnowledgeAuditRecord,
  type KnowledgeChange,
  type KnowledgeFeedbackKind,
  type KnowledgeFeedbackRecord,
  type KnowledgeRecord,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { keysetScope, runKeyset, type KeysetScope, type KeysetSpec } from "./query/keyset.js";
import { SESSION_TITLE_SQL } from "./query/single-candidate.js";
import { parseJson, toKnowledgeAudit, type KnowledgeAuditRow } from "./session-record-codecs.js";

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

export type HistoryPage<Item> =
  { items: Item[]; completeness: Completeness } | { outcome: "invalid_cursor"; reason: string };

/** One page of a Knowledge's audit rows, newest first, with the columns the reader asks for beside the key. */
function auditRows<Row extends AuditKeyRow>(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
  scope: KeysetScope,
  columns: string,
) {
  return runKeyset<Row>(
    db,
    KNOWLEDGE_AUDIT_BY_OCCURRED,
    { ...request, filter: { knowledgeId, projectId } },
    (plan) => ({
      sql: `SELECT ${columns}, a.occurred_at, a.sequence, a.walk_seq
            FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
            WHERE a.knowledge_id = ? AND a.project_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [knowledgeId, projectId, ...plan.whereParameters],
    }),
    scope,
  );
}

export function readAuditPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
  scope: KeysetScope = keysetScope(db),
): HistoryPage<KnowledgeAuditRecord> {
  const page = auditRows<KnowledgeAuditRow & AuditKeyRow>(
    db,
    knowledgeId,
    projectId,
    request,
    scope,
    "a.id, a.knowledge_id, a.project_id, a.action, a.before_json, a.after_json, a.changed_fields_json",
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return { items: page.items.map(toKnowledgeAudit), completeness: page.completeness };
}

/**
 * `snapshot`'s values of the row's changed fields, taken in SQL so that the fields left as they were stay there. A field
 * name is compared with the snapshot's own keys and never read as a JSON path: an imported one may be any text.
 */
function changedValuesSql(snapshot: "a.before_json" | "a.after_json"): string {
  return `(SELECT json_group_object(part.key, CASE WHEN part.type IN ('object', 'array') THEN json(part.value)
             WHEN part.type IN ('true', 'false') THEN json(part.type) ELSE part.value END)
           FROM json_each(${snapshot}) AS part WHERE part.key IN (SELECT value FROM json_each(a.changed_fields_json)))`;
}

interface ChangeRow extends AuditKeyRow {
  id: string;
  action: KnowledgeChange["action"];
  changed_fields_json: string;
  before_values: string | null;
  after_values: string | null;
}

function toKnowledgeChange(row: ChangeRow): KnowledgeChange {
  const changedFields = parseJson<string[]>(row.changed_fields_json, []);
  const values = (stored: string): Partial<KnowledgeRecord> => {
    const snapshot = parseJson<Partial<KnowledgeRecord>>(stored, {});
    // An older snapshot carries no appliesTo; the history reads it as empty (`withKnowledgeDefaults`).
    return changedFields.includes("appliesTo") || row.action === "created" ? { appliesTo: [], ...snapshot } : snapshot;
  };
  return {
    id: row.id,
    action: row.action,
    occurredAt: row.occurred_at,
    changedFields,
    ...(row.before_values === null ? {} : { before: values(row.before_values) }),
    after: values(row.after_values ?? "{}"),
  };
}

export function readChangesPage(
  db: DatabaseSync,
  knowledgeId: string,
  projectId: string,
  request: HistoryPageRequest,
): HistoryPage<KnowledgeChange> {
  const page = auditRows<ChangeRow>(
    db,
    knowledgeId,
    projectId,
    request,
    keysetScope(db),
    `a.id, a.action, a.changed_fields_json,
     CASE WHEN a.action <> 'created' AND a.before_json IS NOT NULL THEN ${changedValuesSql("a.before_json")} END
       AS before_values,
     CASE WHEN a.action = 'created' THEN a.after_json ELSE ${changedValuesSql("a.after_json")} END AS after_values`,
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return { items: page.items.map(toKnowledgeChange), completeness: page.completeness };
}

export function readFeedbackPage(
  db: DatabaseSync,
  knowledgeId: string,
  request: HistoryPageRequest,
  scope: KeysetScope = keysetScope(db),
): HistoryPage<KnowledgeFeedbackRecord> {
  const page = runKeyset(
    db,
    KNOWLEDGE_FEEDBACK_BY_OCCURRED,
    { ...request, filter: { knowledgeId } },
    (plan) => ({
      sql: `SELECT f.id, f.kind, f.session_id, ${SESSION_TITLE_SQL("f")} AS session_title, f.occurred_at, f.reversed_at,
                   f.walk_seq
            FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
            WHERE f.knowledge_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [knowledgeId, ...plan.whereParameters],
    }),
    scope,
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return {
    items: page.items.map((item): KnowledgeFeedbackRecord => ({
      id: item.id,
      kind: item.kind,
      ...(item.session_id ? { sessionId: item.session_id } : {}),
      ...(item.session_title ? { sessionTitle: item.session_title } : {}),
      occurredAt: item.occurred_at,
      ...(item.reversed_at ? { reversedAt: item.reversed_at } : {}),
    })),
    completeness: page.completeness,
  };
}

export type HistoryCursorPage =
  | { list: "history"; items: KnowledgeAuditRecord[]; completeness: Completeness }
  | { list: "feedback"; items: KnowledgeFeedbackRecord[]; completeness: Completeness }
  | { outcome: "invalid_cursor"; reason: string };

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
